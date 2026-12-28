// Shared sign-in, two-factor, account and user management for every page.
// Pages listen for the "auth-changed" event (detail = current user) to show their own edit controls.

(function () {
    const esc = (v) =>
        String(v ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");

    // Use the page's own toasts when it has them, otherwise a small built-in one.
    function toast(kind, message) {
        const pageToast = kind === "error" ? window.App?.showError : window.App?.showSuccess;
        if (pageToast) return pageToast(message);
        const el = document.createElement("div");
        el.className = `toast${kind === "error" ? " toast-error" : ""}`;
        el.setAttribute("role", kind === "error" ? "alert" : "status");
        el.textContent = message;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), kind === "error" ? 8000 : 3000);
    }
    const showError = (m) => toast("error", m);
    const showSuccess = (m) => toast("success", m);

    // Class names from css/site.css, shared with admin.js and cex.js.
    const CLS = {
        input: "input",
        label: "label",
        btn: "btn",
        primary: "btn-primary",
        secondary: "",
        danger: "btn-danger",
        link: "link",
        error: "alert alert-error hidden",
    };

    let me = { authenticated: false };
    const ME_WAIT_MS = 8000;

    // ---------- API ----------

    // body: sent as JSON, or as itself when it's a Blob (a picture: the release cover)
    async function api(method, url, body) {
        const init = { method, credentials: "same-origin", headers: {} };
        if (body instanceof Blob) {
            init.headers["Content-Type"] = body.type || "application/octet-stream";
            init.body = body;
        } else if (body !== undefined) {
            init.headers["Content-Type"] = "application/json";
            init.body = JSON.stringify(body);
        }
        const resp = await fetch(url, init);
        const text = resp.status === 204 ? "" : await resp.text();
        let data = null;
        if (text) {
            try {
                data = JSON.parse(text);
            } catch {
                data = text;
            }
        }
        if (!resp.ok) {
            let msg =
                data?.detail ||
                (resp.status === 429 ? "Too many attempts. Wait a minute and try again." : null) ||
                (resp.status === 401 ? "Please sign in again." : null) ||
                (resp.status === 403 ? "You don't have permission to do that." : null) ||
                data?.title ||
                `Request failed (${resp.status})`;
            if (data?.errors) msg = Object.values(data.errors).flat().join(" ");
            if (resp.status === 401 || resp.status === 403) refreshMe();
            const err = new Error(msg);
            err.status = resp.status;
            throw err;
        }
        // an edit: the copy kept for offline (js/pwa.js) is behind
        if (method !== "GET" && !/^\/api\/(auth|account|users)\b/.test(url)) window.Offline?.changed();
        return data;
    }

    // offline: who you are couldn't be asked, so the pages are read-only, from what's saved (sw.js)
    async function refreshMe() {
        let timer;
        try {
            const late = new Promise((_, reject) => (timer = setTimeout(reject, ME_WAIT_MS, new Error("No answer"))));
            me = await Promise.race([api("GET", "/api/auth/me"), late]);
        } catch (e) {
            me = { authenticated: false, offline: !e.status || e.status >= 500 };
        } finally {
            clearTimeout(timer);
        }
        render();
        return me;
    }

    const mustEnrolMfa = () => me.authenticated && me.mfaRequired && !me.mfaEnabled;

    // ---------- dialogs ----------

    function dialog(title, bodyHtml, { wide = false, onClose } = {}) {
        const root = document.createElement("div");
        root.setAttribute("data-admin-dialog", "");
        root.className = "overlay dialog-layer";
        const titleId = `dialog-${Math.random().toString(36).slice(2)}`;
        root.innerHTML = `
        <div class="panel panel-body${wide ? " panel-wide" : ""}" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
            <button type="button" data-close class="close" aria-label="Close">×</button>
            <h2 class="panel-heading" id="${titleId}">${title}</h2>
            <div data-body>${bodyHtml}</div>
        </div>`;
        let isDirty = null;
        const d = {
            root,
            $: (sel) => root.querySelector(sel),
            $$: (sel) => [...root.querySelectorAll(sel)],
            body: root.querySelector("[data-body]"),
            // a form in the dialog: × , Esc and Cancel (requestClose) ask before throwing its changes away
            guard(fn) {
                isDirty = fn;
            },
            async requestClose() {
                if (isDirty?.() && !(await confirmDialog(DISCARD))) return false;
                d.close();
                return true;
            },
            close() {
                root.remove();
                document.removeEventListener("keydown", onKey);
                if (opener?.isConnected) opener.focus();
                onClose?.();
            },
            error(msg) {
                const el = root.querySelector("[data-error]");
                if (!el) return showError(msg);
                el.textContent = msg || "";
                el.classList.toggle("hidden", !msg);
            },
        };
        const opener = document.activeElement;
        const onKey = (e) => {
            // only the popup on top: a title popup (js/title-modal.js) can sit over a dialog
            if (e.key === "Escape" && root === [...document.querySelectorAll(".overlay:not(.hidden)")].pop()) d.requestClose();
        };
        // only × and Esc close a dialog: a click on the backdrop does nothing, so a form isn't lost by accident
        root.querySelector("[data-close]").onclick = () => d.requestClose();
        document.addEventListener("keydown", onKey);
        document.body.appendChild(root);
        root.querySelector("input:not([type=hidden]), select, textarea")?.focus();
        return d;
    }

    // ---------- confirmations (in place of the browser's confirm() and prompt()) ----------

    const DISCARD = { title: "Discard your changes?", message: "What you've typed here hasn't been saved.", confirmLabel: "Discard", cancelLabel: "Keep editing", danger: true };

    /**
     * A themed yes/no question over whatever is open. Resolves true for yes, false for no, Esc or ×.
     *   title, message      the question, and a line of detail (text, not HTML)
     *   confirmLabel        the yes button ("OK" by default); cancelLabel the no button ("Cancel")
     *   danger              the yes button is red, and Cancel has the focus (Enter won't destroy anything)
     *   input               { label, type, autocomplete }: ask for a value too; resolves it, or null for no
     */
    function confirmDialog({ title, message = "", confirmLabel = "OK", cancelLabel = "Cancel", danger = false, input = null }) {
        return new Promise((resolve) => {
            let answer = input ? null : false;
            const inputId = `confirm-${Math.random().toString(36).slice(2)}`;
            const d = dialog(
                esc(title),
                `
                ${message ? `<p class="confirm-message">${esc(message)}</p>` : ""}
                <form class="stack confirm-form">
                    ${input ? `<div><label class="label" for="${inputId}">${esc(input.label)}</label><input id="${inputId}" name="value" type="${esc(input.type ?? "text")}" autocomplete="${esc(input.autocomplete ?? "off")}" class="input" required></div>` : ""}
                    <div class="actions">
                        <button type="button" class="btn" data-no>${esc(cancelLabel)}</button>
                        <button type="submit" class="btn ${danger ? "btn-danger-solid" : "btn-primary"}" data-yes>${esc(confirmLabel)}</button>
                    </div>
                </form>`,
                { onClose: () => resolve(answer) },
            );
            d.root.classList.add("confirm-dialog");
            d.root.querySelector("[role=dialog]").setAttribute("role", "alertdialog");
            const form = d.$("form");
            d.$("[data-no]").onclick = () => d.close();
            form.onsubmit = (e) => {
                e.preventDefault();
                answer = input ? form.value.value : true;
                d.close();
            };
            (input ? form.value : danger ? d.$("[data-no]") : d.$("[data-yes]")).focus();
        });
    }

    // Disable the submit button while a request runs, and surface errors in the dialog.
    async function busy(d, button, fn) {
        d.error("");
        button.disabled = true;
        try {
            return await fn();
        } catch (e) {
            d.error(e.message);
        } finally {
            button.disabled = false;
        }
    }

    // ---------- sign in ----------

    function openLogin() {
        const d = dialog(
            "Sign in",
            `
            <div data-error class="${CLS.error}" role="alert"></div>
            <form data-step="password" class="stack">
                <div><label class="label" for="login-user">Username</label><input id="login-user" name="userName" autocomplete="username" class="input" required></div>
                <div><label class="label" for="login-pass">Password</label><input id="login-pass" name="password" type="password" autocomplete="current-password" class="input" required></div>
                <label class="check"><input type="checkbox" name="rememberMe" checked> Keep me signed in</label>
                <button class="btn btn-primary btn-block">Continue</button>
            </form>
            <form data-step="mfa" class="stack hidden">
                <p class="muted" data-mfa-hint>Enter the 6-digit code from your authenticator app.</p>
                <div data-code><label class="label" for="login-code">Authentication code</label><input id="login-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" class="input input-code"></div>
                <div data-recovery class="hidden"><label class="label" for="login-recovery">Recovery code</label><input id="login-recovery" name="recoveryCode" autocomplete="off" class="input code"></div>
                <label class="check" data-remember><input type="checkbox" name="rememberDevice"> Don't ask again on this device for 30 days</label>
                <button class="btn btn-primary btn-block">Verify</button>
                <p style="text-align:center"><button type="button" data-toggle-recovery class="link">Use a recovery code instead</button></p>
            </form>`,
        );

        const pw = d.$('[data-step="password"]');
        const mfa = d.$('[data-step="mfa"]');
        let useRecovery = false;

        pw.onsubmit = (e) => {
            e.preventDefault();
            busy(d, pw.querySelector("button"), async () => {
                const res = await api("POST", "/api/auth/login", {
                    userName: pw.userName.value,
                    password: pw.password.value,
                    rememberMe: pw.rememberMe.checked,
                });
                if (res.requiresMfa) {
                    pw.classList.add("hidden");
                    mfa.classList.remove("hidden");
                    mfa.code.focus();
                } else {
                    await signedIn(d);
                }
            });
        };

        d.$("[data-toggle-recovery]").onclick = () => {
            useRecovery = !useRecovery;
            d.$("[data-code]").classList.toggle("hidden", useRecovery);
            d.$("[data-recovery]").classList.toggle("hidden", !useRecovery);
            d.$("[data-remember]").classList.toggle("hidden", useRecovery);
            d.$("[data-toggle-recovery]").textContent = useRecovery
                ? "Use your authenticator app instead"
                : "Use a recovery code instead";
            (useRecovery ? mfa.recoveryCode : mfa.code).focus();
        };

        mfa.onsubmit = (e) => {
            e.preventDefault();
            busy(d, mfa.querySelector("button"), async () => {
                await api(
                    "POST",
                    "/api/auth/login/mfa",
                    useRecovery
                        ? { recoveryCode: mfa.recoveryCode.value }
                        : { code: mfa.code.value, rememberDevice: mfa.rememberDevice.checked },
                );
                await signedIn(d);
            });
        };
    }

    async function signedIn(d) {
        d.close();
        await refreshMe();
        showSuccess(`Signed in as ${me.userName}`);
        if (mustEnrolMfa()) openMfaSetup();
    }

    async function signOut() {
        await api("POST", "/api/auth/logout").catch(() => {});
        await refreshMe();
        window.App?.closeModal?.();
        showSuccess("Signed out");
    }

    // ---------- MFA enrolment ----------

    async function openMfaSetup() {
        let setup;
        try {
            setup = await api("POST", "/api/account/mfa/setup");
        } catch (e) {
            return showError(e.message);
        }
        const d = dialog(
            "Set up two-factor authentication",
            `
            ${mustEnrolMfa() ? `<p class="alert alert-warn">You need two-factor authentication before you can make changes.</p>` : ""}
            <div data-error class="${CLS.error}" role="alert"></div>
            <div data-enrol class="stack">
                <p class="muted">1. Scan this QR code with an authenticator app (Aegis, 2FAS, Google Authenticator, 1Password…).</p>
                <div class="qr"><div data-qr></div></div>
                <p class="faint" style="text-align:center;font-size:13px">Can't scan? Enter this key manually:<br><code style="color:var(--ink);user-select:all">${esc(setup.sharedKey)}</code></p>
                <form class="stack">
                    <label class="muted" for="mfa-code">2. Enter the 6-digit code the app shows.</label>
                    <input id="mfa-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" class="input input-code" required>
                    <button class="btn btn-primary btn-block">Turn on two-factor</button>
                </form>
            </div>
            <div data-codes class="hidden"></div>`,
        );

        const qr = d.$("[data-qr]");
        if (window.QRCode) {
            new QRCode(qr, { text: setup.otpauthUri, width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M });
        } else {
            qr.parentElement.remove();
        }

        const form = d.$("form");
        form.code.focus();
        form.onsubmit = (e) => {
            e.preventDefault();
            busy(d, form.querySelector("button"), async () => {
                const res = await api("POST", "/api/account/mfa/enable", { code: form.code.value });
                d.$("[data-enrol]").classList.add("hidden");
                showRecoveryCodes(d, res.recoveryCodes);
                await refreshMe();
            });
        };
    }

    function showRecoveryCodes(d, codes) {
        const el = d.$("[data-codes]");
        el.classList.remove("hidden");
        el.innerHTML = `
            <p class="alert alert-ok">Two-factor authentication is on.</p>
            <p class="muted" style="margin-bottom:12px">Save these recovery codes somewhere safe, like a password manager. Each one works once if you lose your authenticator.</p>
            <div class="codes" style="margin-bottom:16px">
                ${codes.map((c) => `<div>${esc(c)}</div>`).join("")}
            </div>
            <div class="actions">
                <button type="button" data-copy class="btn">Copy</button>
                <button type="button" data-download class="btn push">Download</button>
                <button type="button" data-done class="btn btn-primary">I've saved them</button>
            </div>`;
        const text = `Movies recovery codes for ${me.userName ?? ""}\n\n${codes.join("\n")}\n`;
        el.querySelector("[data-copy]").onclick = async () => {
            await navigator.clipboard?.writeText(text);
            showSuccess("Copied");
        };
        el.querySelector("[data-download]").onclick = () => {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
            a.download = "movies-recovery-codes.txt";
            a.click();
            URL.revokeObjectURL(a.href);
        };
        el.querySelector("[data-done]").onclick = () => d.close();
    }

    // ---------- account ----------

    async function openAccount() {
        let mfa, home;
        try {
            [mfa, home] = await Promise.all([api("GET", "/api/account/mfa"), api("GET", "/api/account/address")]);
        } catch (e) {
            return showError(e.message);
        }
        const d = dialog(
            "Your account",
            `
            <div data-error class="${CLS.error}" role="alert"></div>
            <p class="muted">Signed in as <b style="color:var(--ink)">${esc(me.userName)}</b>, ${esc(me.roles.join(", ") || "no role")}</p>

            <h3 class="subhead">Home address</h3>
            <form data-address class="boxed stack">
                <p class="muted address-note">The CeX tracker shows how far stores are from here. Only you can see it, and only the postcode is used to find it on the map.</p>
                <textarea name="address" rows="3" maxlength="500" autocomplete="street-address" aria-label="Home address" class="input"
                    placeholder="12 High Street&#10;Doncaster&#10;DN1 1AA" required>${esc(home.address ?? "")}</textarea>
                <p data-located class="status-on${home.postcode ? "" : " hidden"}">Located by postcode <b>${esc(home.postcode ?? "")}</b></p>
                <div class="actions">
                    <button type="button" data-remove-address class="btn btn-danger push${home.address ? "" : " hidden"}">Remove</button>
                    <button class="btn">Save address</button>
                </div>
            </form>

            <h3 class="subhead">Two-factor authentication</h3>
            <div class="boxed stack">
                ${
                    mfa.enabled
                        ? `<p class="status-on">On, with ${mfa.recoveryCodesLeft} recovery codes left</p>
                           <form data-regen class="inline-field">
                               <input name="code" inputmode="numeric" maxlength="7" placeholder="Current code" aria-label="Current authentication code" class="input" required>
                               <button class="btn">New recovery codes</button>
                           </form>
                           ${mfa.required ? "" : `<button type="button" data-disable class="btn btn-danger">Turn off two-factor</button>`}`
                        : `<p class="status-off">Off${mfa.required ? ". You need it to make changes." : ""}</p>
                           <button type="button" data-setup class="btn btn-primary">Set up two-factor</button>`
                }
                <div data-codes class="hidden"></div>
            </div>

            <h3 class="subhead">Change password</h3>
            <form data-password class="boxed stack">
                <input name="currentPassword" type="password" autocomplete="current-password" placeholder="Current password" aria-label="Current password" class="input" required>
                <input name="newPassword" type="password" autocomplete="new-password" placeholder="New password, 12 or more characters" aria-label="New password" minlength="12" class="input" required>
                <button class="btn">Change password</button>
            </form>`,
        );

        d.$("[data-setup]")?.addEventListener("click", () => {
            d.close();
            openMfaSetup();
        });

        const regen = d.$("[data-regen]");
        if (regen)
            regen.onsubmit = (e) => {
                e.preventDefault();
                busy(d, regen.querySelector("button"), async () => {
                    const res = await api("POST", "/api/account/mfa/recovery-codes", { code: regen.code.value });
                    regen.remove();
                    showRecoveryCodes(d, res.recoveryCodes);
                });
            };

        d.$("[data-disable]")?.addEventListener("click", async (e) => {
            const button = e.currentTarget;
            const password = await confirmDialog({
                title: "Turn off two-factor?",
                message: "You'll only need your password to sign in. Enter it to confirm.",
                input: { label: "Password", type: "password", autocomplete: "current-password" },
                confirmLabel: "Turn off",
                danger: true,
            });
            if (!password) return;
            busy(d, button, async () => {
                await api("POST", "/api/account/mfa/disable", { password });
                d.close();
                await refreshMe();
                showSuccess("Two-factor authentication turned off");
            });
        });

        // Pages that use the address (the CeX tracker) listen for "home-changed" (detail = { postcode } or null).
        const addrForm = d.$("[data-address]");
        let savedAddress = home.address ?? "";
        d.guard(() => addrForm.address.value.trim() !== savedAddress.trim());
        const showAddress = (address, postcode) => {
            savedAddress = address ?? "";
            addrForm.address.value = savedAddress;
            const located = addrForm.querySelector("[data-located]");
            located.classList.toggle("hidden", !postcode);
            located.innerHTML = `Located by postcode <b>${esc(postcode ?? "")}</b>`;
            addrForm.querySelector("[data-remove-address]").classList.toggle("hidden", !address);
            document.dispatchEvent(new CustomEvent("home-changed", { detail: postcode ? { postcode } : null }));
        };
        addrForm.onsubmit = (e) => {
            e.preventDefault();
            busy(d, addrForm.querySelector("button:not([type=button])"), async () => {
                const res = await api("PUT", "/api/account/address", { address: addrForm.address.value });
                showAddress(res.address, res.postcode);
                showSuccess(`Address saved: ${res.postcode}${res.place ? `, ${res.place}` : ""}`);
            });
        };
        addrForm.querySelector("[data-remove-address]").onclick = async (e) => {
            const button = e.currentTarget;
            const sure = await confirmDialog({
                title: "Remove your address?",
                message: "The CeX tracker goes back to measuring from a store.",
                confirmLabel: "Remove",
                danger: true,
            });
            if (!sure) return;
            busy(d, button, async () => {
                await api("DELETE", "/api/account/address");
                showAddress(null, null);
                showSuccess("Address removed");
            });
        };

        const pwForm = d.$("[data-password]");
        pwForm.onsubmit = (e) => {
            e.preventDefault();
            busy(d, pwForm.querySelector("button"), async () => {
                await api("POST", "/api/account/password", {
                    currentPassword: pwForm.currentPassword.value,
                    newPassword: pwForm.newPassword.value,
                });
                pwForm.reset();
                showSuccess("Password changed");
            });
        };
    }

    // ---------- users (Admin) ----------

    function randomPassword() {
        const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        const bytes = crypto.getRandomValues(new Uint8Array(20));
        return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    }

    async function openUsers() {
        const d = dialog(
            "Users",
            `
            <div data-error class="${CLS.error}" role="alert"></div>
            <div data-notice class="alert alert-ok hidden"></div>
            <div class="table-wrap">
                <table class="table">
                    <thead><tr>
                        <th>User</th><th>Role</th><th>Two-factor</th><th>Status</th><th class="num">Actions</th>
                    </tr></thead>
                    <tbody data-rows></tbody>
                </table>
            </div>
            <h3 class="subhead">Add a user</h3>
            <form data-create class="boxed user-form">
                <div><label class="label" for="new-user">Username</label><input id="new-user" name="userName" autocomplete="off" class="input" required></div>
                <div><label class="label" for="new-pass">Password</label>
                    <div class="inline-field"><input id="new-pass" name="password" autocomplete="new-password" minlength="12" class="input code" required>
                    <button type="button" data-generate class="btn">Generate</button></div></div>
                <div><label class="label" for="new-role">Role</label><select id="new-role" name="role" class="input"><option>Editor</option><option>Admin</option></select></div>
                <button class="btn btn-primary">Add user</button>
            </form>
            <p class="faint" style="font-size:13px;margin-top:8px">New users set up two-factor authentication the first time they sign in.</p>`,
            { wide: true },
        );

        const notice = (msg) => {
            const el = d.$("[data-notice]");
            el.innerHTML = msg;
            el.classList.toggle("hidden", !msg);
        };

        async function load() {
            const users = await api("GET", "/api/users");
            d.$("[data-rows]").innerHTML = users
                .map((u) => {
                    const self = u.userName === me.userName;
                    const role = u.roles[0] ?? "";
                    return `
                <tr data-id="${esc(u.id)}" data-name="${esc(u.userName)}">
                    <td><b>${esc(u.userName)}</b>${self ? ' <span class="faint">(you)</span>' : ""}</td>
                    <td><select data-role class="input" style="width:auto;min-height:32px;padding:4px 28px 4px 8px" aria-label="Role for ${esc(u.userName)}" ${self ? "disabled" : ""}>
                        ${["Editor", "Admin"].map((r) => `<option ${r === role ? "selected" : ""}>${r}</option>`).join("")}
                    </select></td>
                    <td>${u.mfaEnabled ? '<span class="status-on">On</span>' : '<span class="status-off">Off</span>'}</td>
                    <td>${u.lockedOut ? '<span class="status-bad">Locked</span>' : '<span class="muted">Active</span>'}</td>
                    <td class="num">
                        ${self ? "" : `
                        <button data-act="${u.lockedOut ? "unlock" : "lock"}" class="btn btn-small">${u.lockedOut ? "Unlock" : "Lock"}</button>
                        <button data-act="reset-password" class="btn btn-small">Reset password</button>
                        ${u.mfaEnabled ? `<button data-act="reset-mfa" class="btn btn-small">Reset 2FA</button>` : ""}
                        <button data-act="delete" class="btn btn-small btn-danger">Delete</button>`}
                    </td>
                </tr>`;
                })
                .join("");
        }

        d.$("[data-rows]").addEventListener("change", (e) => {
            if (!e.target.matches("[data-role]")) return;
            const id = e.target.closest("tr").dataset.id;
            busy(d, e.target, async () => {
                await api("PUT", `/api/users/${id}/role`, { role: e.target.value });
                await load();
            });
        });

        d.$("[data-rows]").addEventListener("click", async (e) => {
            const btn = e.target.closest("[data-act]");
            if (!btn) return;
            const tr = btn.closest("tr");
            const { id, name } = tr.dataset;
            const act = btn.dataset.act;
            const question = {
                lock: { title: `Lock ${name}?`, message: "They'll be signed out and can't sign in until unlocked.", confirmLabel: "Lock", danger: true },
                "reset-mfa": { title: `Reset two-factor for ${name}?`, message: "They'll have to set it up again the next time they sign in.", confirmLabel: "Reset two-factor", danger: true },
                delete: { title: `Delete ${name}?`, message: "This can't be undone.", confirmLabel: "Delete", danger: true },
                "reset-password": { title: `Reset ${name}'s password?`, message: "A new random password will be shown once.", confirmLabel: "Reset password", danger: true },
            }[act];
            if (question && !(await confirmDialog(question))) return;
            notice("");
            busy(d, btn, async () => {
                if (act === "delete") await api("DELETE", `/api/users/${id}`);
                else if (act === "reset-password") {
                    const password = randomPassword();
                    await api("POST", `/api/users/${id}/reset-password`, { password });
                    notice(`New password for <b>${esc(name)}</b>: <code style="user-select:all">${esc(password)}</code>`);
                } else await api("POST", `/api/users/${id}/${act}`);
                await load();
            });
        });

        const form = d.$("[data-create]");
        d.$("[data-generate]").onclick = () => (form.password.value = randomPassword());
        form.onsubmit = (e) => {
            e.preventDefault();
            busy(d, form.querySelector("button[type=submit], button:not([type])"), async () => {
                const userName = form.userName.value.trim();
                const password = form.password.value;
                await api("POST", "/api/users", { userName, password, role: form.role.value });
                form.reset();
                notice(`Created <b>${esc(userName)}</b> with password <code style="user-select:all">${esc(password)}</code>`);
                await load();
            });
        };

        try {
            await load();
        } catch (e) {
            d.error(e.message);
        }
    }

    // ---------- page integration ----------

    // ---------- the account in the top bar ----------

    const PERSON = `<svg class="person-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="6.5" r="3.5" /><path d="M3 17.5c.8-3.6 3.5-5 7-5s6.2 1.4 7 5" /></svg>`;

    function openAccountMenu(open) {
        const button = document.querySelector("[data-account-menu]");
        if (!button) return;
        button.setAttribute("aria-expanded", String(open));
        document.getElementById("accountMenu").classList.toggle("is-open", open);
    }
    // anything pressed closes it, except its own button (capture: the theme button keeps its clicks to itself)
    document.addEventListener("click", (e) => !e.target.closest?.("[data-account-menu]") && openAccountMenu(false), true);
    document.addEventListener("keydown", (e) => {
        const button = document.querySelector("[data-account-menu]");
        if (e.key !== "Escape" || button?.getAttribute("aria-expanded") !== "true") return;
        openAccountMenu(false);
        button.focus();
    });

    const NO_SIGNAL = `<svg class="person-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M2 8a12 12 0 0 1 4-2.6M10 4.5A12 12 0 0 1 18 8M5 11.5a7 7 0 0 1 3.5-2M12.5 9.8a7 7 0 0 1 2.5 1.7M10 15.5h.01M3 2l14 16" /></svg>`;

    // "Saved for offline today 14:02. Update now", in the installed app: in the account menu, or the footer signed out
    function renderOfflineLine() {
        const html = window.Offline?.line() ?? "";
        const inMenu = document.querySelector("#accountMenu [data-offline-line]");
        let inFooter = document.querySelector("#footer [data-offline-line]");
        if (!inFooter && document.getElementById("footer")) {
            inFooter = document.createElement("span");
            inFooter.className = "offline-line";
            inFooter.dataset.offlineLine = "";
            document.getElementById("footer").appendChild(inFooter);
        }
        for (const [el, text] of [[inMenu, html], [inFooter, me.authenticated || me.offline ? "" : html]]) {
            if (!el) continue;
            el.innerHTML = text;
            el.classList.toggle("hidden", !text);
        }
    }
    document.addEventListener("offline-changed", renderOfflineLine);

    function render() {
        const footer = document.getElementById("authArea");
        if (footer) {
            if (me.offline) {
                const saved = window.Offline?.saved();
                footer.innerHTML = `
                    <button type="button" class="account-button" data-account-menu aria-label="Offline" aria-expanded="false" aria-controls="accountMenu">${NO_SIGNAL}</button>
                    <div class="account-menu" id="accountMenu">
                    <span><b>Offline</b>${saved ? `, showing what was saved ${esc(saved)}` : ""}</span>
                    <button type="button" data-retry class="link">Try again</button>
                    </div>`;
                const menuButton = footer.querySelector("[data-account-menu]");
                menuButton.onclick = () => openAccountMenu(menuButton.getAttribute("aria-expanded") !== "true");
                footer.querySelector("[data-retry]").onclick = () => location.reload();
            } else if (!me.authenticated) {
                footer.innerHTML = `<button type="button" data-login class="link sign-in">${PERSON}<span>Sign in</span></button>`;
                footer.querySelector("[data-login]").onclick = openLogin;
            } else {
                // in a row on a computer; on a phone, a menu behind the button (css: .account-menu)
                footer.innerHTML = `
                    <button type="button" class="account-button" data-account-menu aria-label="Your account" aria-expanded="false" aria-controls="accountMenu">${PERSON}</button>
                    <div class="account-menu" id="accountMenu">
                    <span>Signed in as <b>${esc(me.userName)}</b></span>
                    <button type="button" data-account class="link">Account</button>
                    ${me.isAdmin ? `<button type="button" data-users class="link">Users</button>` : ""}
                    ${me.canEdit ? `<a href="/watches" class="link">Watches</a>` : ""}
                    ${me.canEdit && document.body.dataset.exportUrl ? `<a href="${document.body.dataset.exportUrl}" class="link">Export CSV</a>` : ""}
                    <span class="offline-line hidden" data-offline-line></span>
                    <button type="button" data-logout class="link">Sign out</button>
                    </div>`;
                const menuButton = footer.querySelector("[data-account-menu]");
                menuButton.onclick = () => openAccountMenu(menuButton.getAttribute("aria-expanded") !== "true");
                footer.querySelector("[data-account]").onclick = openAccount;
                footer.querySelector("[data-users]")?.addEventListener("click", openUsers);
                footer.querySelector("[data-logout]").onclick = signOut;
            }
        }
        renderOfflineLine();
        // The page's own scripts come after this one and listen for this event. If /api/auth/me answers
        // before the browser has run them all, wait for them, or a page would miss it (and, say, the
        // editor page would sit on "Loading…").
        const announce = () => document.dispatchEvent(new CustomEvent("auth-changed", { detail: me }));
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", announce, { once: true });
        else announce();
    }

    // back in signal: who you are, and what you can edit, again
    window.addEventListener("online", () => me.offline && refreshMe());
    document.addEventListener("offline-changed", () => me.offline && !document.querySelector("#accountMenu.is-open") && renderSaved());
    function renderSaved() {
        const text = document.querySelector("#accountMenu > span");
        const saved = window.Offline?.saved();
        if (text && saved) text.innerHTML = `<b>Offline</b>, showing what was saved ${esc(saved)}`;
    }

    window.Auth = {
        get me() {
            return me;
        },
        mustEnrolMfa,
        api,
        dialog,
        busy,
        confirm: confirmDialog,
        confirmDiscard: () => confirmDialog(DISCARD),
        esc,
        CLS,
        showError,
        showSuccess,
        openLogin,
        openMfaSetup,
    };

    refreshMe().then(() => {
        if (!me.authenticated && (location.hash === "#login" || new URLSearchParams(location.search).has("admin")))
            openLogin();
    });
})();
