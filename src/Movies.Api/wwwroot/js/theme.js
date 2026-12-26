// Theme picker shared by every page. The default look lives in css/site.css; each other theme is
// one file in css/themes/ plus the hero artwork below. The choice is remembered per browser.
// An inline script in each page's <head> loads the saved theme's stylesheet before first paint.

(function () {
    const KEY = "theme";
    const v = document.documentElement.dataset.assetVersion || "";

    const xs = Array.from({ length: 14 }, (_, i) => `<i style="--i:${i}">✕</i>`).join("");
    // Halloween's jack-o'-lantern: ribs, a carved face, and the candle behind it (css: .hw-pumpkin, .hw-fire)
    const FACE = "M118 176 152 120 178 182ZM222 182 248 120 282 176ZM188 206 200 184 212 206ZM88 214 122 230 134 216 148 238 174 242 182 228 196 244 220 243 230 228 246 238 266 230 276 214 312 212 C296 268 252 292 200 292 148 292 104 268 88 214Z";
    const PUMPKIN = `<svg class="hw-pumpkin" viewBox="0 0 400 350"><defs><radialGradient id="hwSkin" cx="50%" cy="62%" r="62%"><stop offset="0" stop-color="#e8650c"/><stop offset=".55" stop-color="#a83a04"/><stop offset="1" stop-color="#2b0c00"/></radialGradient><radialGradient id="hwFire" cx="50%" cy="78%" r="75%"><stop offset="0" stop-color="#fffbd0"/><stop offset=".4" stop-color="#ffc638"/><stop offset="1" stop-color="#ff6a00"/></radialGradient></defs><path d="M188 58C186 34 176 22 160 14L184 4C204 16 214 34 216 58Z" fill="#3a2c10"/>${[[72, 66], [328, 66], [120, 78], [280, 78], [164, 74], [236, 74], [200, 58]].map(([x, rx]) => `<ellipse cx="${x}" cy="194" rx="${rx}" ry="${Math.round(138 - Math.abs(x - 200) / 5)}" fill="url(#hwSkin)" stroke="#1d0800" stroke-opacity=".55" stroke-width="3"/>`).join("")}<path d="${FACE}" fill="#2a0900" transform="translate(-4 -5)"/><path class="hw-fire" d="${FACE}" fill="url(#hwFire)"/></svg>`;
    const petals = Array.from({ length: 10 }, (_, i) => `<b style="--i:${i}"></b>`).join("");

    // Hero photos: film stills come from TMDB's image server (like the posters); the default
    // theme's cinema photos are CC BY 2.0 from Wikimedia Commons and live in img/.
    const TMDB = "https://image.tmdb.org/t/p";
    // pos: optional object-position, to keep an off-centre subject in frame when the photo is cropped
    const still = (film, path, pos) => ({
        film,
        pos,
        src: `${TMDB}/w1280${path}`,
        srcset: `${TMDB}/w780${path} 780w, ${TMDB}/w1280${path} 1280w, ${TMDB}/original${path} 3840w`,
        thumb: `${TMDB}/w300${path}`,
    });
    // GTA VI: the Vice City logo, and panels like the ones on the series' covers, each with an official screenshot.
    // Six at a time, shuffled on every load; pos keeps the subject in a tall, narrow panel. (css: .vi-*)
    const LEONIDA = [
        ["jason-and-lucia-01", "58% 30%"], ["jason-and-lucia-03", "36% 50%"], ["jason-and-lucia-08", "42% 50%"], ["jason-and-lucia-09", "56% 40%"],
        ["jason-and-lucia-11", "62% 40%"], ["vice-city-08", "42% 40%"], ["vice-city-11", "24% 40%"], ["vice-city-17", "50% 60%"], ["vice-city-19", "14% 40%"],
        ["vice-city-24", "50% 60%"], ["vice-city-27", "62% 40%"], ["leonida-keys-01", "70% 60%"], ["leonida-keys-06", "62% 40%"],
        ["mount-kalaga-national-park-02", "48% 40%"], ["grassrivers-04", "58% 40%"],
    ];
    const panels = () => {
        // the logo covers the first panels, so those are always places, not faces
        const shuffled = LEONIDA.map((p) => [Math.random(), p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
        const people = shuffled.filter(([file]) => file.startsWith("jason")), places = shuffled.filter(([file]) => !file.startsWith("jason"));
        const deck = [places[0], places[1], people[0], people[1], places[2], people[2]];
        return `<div class="vi-panels">${deck.map(([file, pos]) => `<span><img src="img/gta-vi/${file}.webp" style="object-position:${pos}" alt="" decoding="async"></span>`).join("")}</div>`;
    };
    const SEATS_CREDIT = `Photo: <a class="link" href="https://commons.wikimedia.org/wiki/File:Empty_Movie_Theater_(54280927025).jpg" target="_blank" rel="noopener">Eden, Janine and Jim</a>, <a class="link" href="https://creativecommons.org/licenses/by/2.0" target="_blank" rel="noopener">CC BY 2.0</a>`;

    const THEMES = [
        {
            id: "house",
            name: "Picture house",
            note: "The default: a cinema marquee",
            swatch: "linear-gradient(135deg,#ffc861 50%,#3a0b12 50%)",
            color: "#240509",
            tagline: "Now showing",
            art: "",
            photos: [
                { src: "img/seats-1.jpg", thumb: "img/seats-1.jpg", credit: SEATS_CREDIT },
                { src: "img/seats-2.jpg", thumb: "img/seats-2.jpg", credit: SEATS_CREDIT.replace("Empty_Movie_Theater_(54280927025)", "Empty_Movie_Theater_Seats_(54279616742)") },
            ],
        },
        {
            id: "silent-voice",
            name: "A Silent Voice",
            note: "Spring sky over the bridge",
            swatch: "linear-gradient(135deg,#f4c6cf 50%,#8fc3e6 50%)",
            color: "#dcecf8",
            tagline: "I want you to help me live",
            art: `<div class="sv-xs">${xs}</div><div class="sv-petals">${petals}</div>`,
            photos: [
                still("A Silent Voice", "/q5HZvtyqG8Vz39Ee9uTQbLeEml.jpg"),
                still("A Silent Voice", "/5lAMQMWpXMsirvtLLvW7cJgEPkU.jpg"),
                still("A Silent Voice", "/aUHovhqOrvXV6j8QlLBbLrFLDHf.jpg"),
            ],
        },
        {
            id: "back-to-the-future",
            name: "Back to the Future",
            note: "Time circuits on",
            swatch: "linear-gradient(135deg,#ffd23f,#ff6a13 55%,#b3121b)",
            color: "#0c0a1c",
            tagline: "Where we're going, we don't need roads",
            art: `<div class="bttf-trail"></div><div class="bttf-trail"></div>`,
            photos: [
                still("Back to the Future", "/2H2YYbn8wDzYXtak83Md6PAwMdp.jpg"),
                still("Back to the Future", "/5bzPWQ2dFUl2aZKkp7ILJVVkRed.jpg"),
                still("Back to the Future", "/pZCLGHynFPOv8dve6u9waxknLth.jpg"),
            ],
        },
        {
            id: "lion-king",
            name: "The Lion King",
            note: "Sunrise over Pride Rock",
            swatch: "radial-gradient(circle at 60% 40%,#ffd36b 0 30%,#e8661c 31% 60%,#3a1406 61%)",
            color: "#c9521a",
            tagline: "Remember who you are",
            art: "",
            photos: [
                still("The Lion King", "/kAZ0AtzFlsP9tikLevnz2x84QA8.jpg"),
                still("The Lion King", "/wXfAvsPZqBDJ8U78F2IAzsUxtNh.jpg"),
                still("The Lion King", "/wXsQvli6tWqja51pYxXNG1LFIGV.jpg"),
            ],
        },
        {
            id: "halloween",
            name: "Halloween",
            note: "Haddonfield, 1978 and 2018",
            swatch: "radial-gradient(circle at 50% 55%,#ff7a1a 0 42%,#000 44%)",
            color: "#000000",
            tagline: "The night he came home",
            art: PUMPKIN,
            photos: [
                still("Halloween (1978)", "/aRka9neADW1M0Zf9lF8kW2jEgXe.jpg"),
                still("Halloween (1978)", "/nC2xGswJAOml7aBTDprujidXbLr.jpg"),
                still("Halloween (1978)", "/6Io0gvfEVpMQsB46yXOKCpSJOoJ.jpg"),
                still("Halloween (2018)", "/8VjIXC2x8SHwAO52rfFpejKL4wc.jpg"),
                still("Halloween (2018)", "/oaMqiKK46Pj9eP3udRrcA9u1PrK.jpg"),
                still("Halloween (2018)", "/hO1oTBGNxO5fBKVEuWnSpICJH7c.jpg"),
            ],
        },
        {
            id: "terrifier",
            name: "Terrifier",
            note: "Art's makeup, all three films",
            swatch: "linear-gradient(135deg,#fff 50%,#000 50%)",
            color: "#f2efe8",
            tagline: "He never speaks. He just smiles",
            art: "",
            photos: [
                still("Terrifier", "/kRQQrg4ItP7CMdr8PLZBYUNsOLf.jpg"),
                still("Terrifier", "/zDEh4zB0oRaYNmbOhkLN6weWusS.jpg"),
                still("Terrifier 2", "/rr7ygjnaoZIR6G3uD7tpeZIEvqN.jpg", "78% 25%"),
                still("Terrifier 2", "/y5Z0WesTjvn59jP6yo459eUsbli.jpg"),
                still("Terrifier 3", "/gMQibswELoKmB60imE7WFMlCuqY.jpg"),
                still("Terrifier 3", "/xlkclSE4aq7r3JsFIJRgs21zUew.jpg"),
            ],
        },
        {
            id: "minecraft",
            name: "Minecraft",
            note: "Dirt, stone and a splash of yellow",
            swatch: "linear-gradient(180deg,#5d9e34 0 35%,#7a5536 35%)",
            color: "#3b2a1d",
            tagline: "Also try the movie!",
            art: "",
            photos: [
                still("A Minecraft Movie", "/4MWc9Ur80Wo0B1fVVTnV0CoSh6A.jpg"),
                still("A Minecraft Movie", "/37XMhY36NjVAZxyicQoqjRNKZgU.jpg"),
                still("A Minecraft Movie", "/7llloavh3phHfk4Jcc1DI6x3Ykp.jpg"),
                still("A Minecraft Movie", "/lEkq2xPYtvEGx2iKkClN3p5uxFQ.jpg"),
            ],
        },
        {
            id: "synthwave",
            name: "Synthwave",
            note: "80s neon on a night drive",
            swatch: "linear-gradient(180deg,#ff3cac 0 45%,#2b0b4f 45%)",
            thumbStyle: "background:linear-gradient(180deg,#1a0633 0 30%,#ff3cac 30% 38%,#1a0633 38% 44%,#ffb347 44% 52%,#0b0218 52%),repeating-linear-gradient(90deg,transparent 0 10px,#ff3cac 10px 11px)",
            color: "#12021f",
            tagline: "Press play",
            art: `<div class="sw-sun"></div><div class="sw-grid"></div>`,
            photos: [],
        },
        {
            id: "gta-vi",
            name: "GTA VI",
            note: "Vice City, Leonida",
            swatch: "linear-gradient(150deg,#4058d6,#7d43cf 30%,#f4618a 62%,#ffc46b)",
            thumb: "img/gta-vi/logo.webp",
            color: "#1d0b33",
            tagline: "Only in Leonida",
            art: () => `${panels()}<img class="vi-logo" src="img/gta-vi/logo.webp" alt="">`,
            credit: `Logo and screenshots from <a class="link" href="https://www.rockstargames.com/VI" target="_blank" rel="noopener">Grand Theft Auto VI</a> © Rockstar Games`,
            photos: [],
        },
        {
            id: "gruvbox",
            name: "Gruvbox",
            note: "Retro groove, in a Vim buffer",
            swatch: "linear-gradient(135deg,#fabd2f 0 25%,#fe8019 25% 50%,#8ec07c 50% 75%,#282828 75%)",
            thumbStyle: "background:linear-gradient(180deg,transparent 0 30%,#3c3836 30% 46%,transparent 46% 80%,#504945 80%),linear-gradient(90deg,#32302f 0 18%,#282828 18%)",
            color: "#1d2021",
            tagline: "Press play",
            art: `<div class="gb-tree"><p class="gb-help">" Press ? for help</p><p class="gb-root">~/watchlog/</p><p class="gb-dir">▾ genres/</p>${["drama", "comedy", "horror", "animation", "action", "fantasy", "adventure", "anime", "sci-fi", "family"].map((g) => `<p class="gb-dir">    ▸ ${g}/</p>`).join("")}<p class="gb-dir">▸ series/</p><p class="gb-dir">▸ releases/</p></div>`,
            photos: [],
        },
        {
            id: "hocus-pocus",
            name: "Hocus Pocus",
            note: "The Sanderson sisters, 1993 and 2022",
            swatch: "linear-gradient(135deg,#7ac74f 0 33%,#8e2b3a 33% 66%,#6a3aa2 66%)",
            color: "#140d24",
            tagline: "It's just a bunch of hocus pocus",
            art: `<div class="hp-candles">${Array.from({ length: 5 }, (_, i) => `<i style="--i:${i}"><b></b></i>`).join("")}</div>`,
            photos: [
                still("Hocus Pocus", "/c4Fl1cWiXcq4uJdOQudQClFjhho.jpg", "70% 40%"),
                still("Hocus Pocus 2", "/rieC3nBDV7VkSkYZW1se3fN3ilC.jpg"),
                still("Hocus Pocus", "/hGRz3buKI31IF8g8wZfawtAwjHr.jpg"),
                still("Hocus Pocus 2", "/ml8YBTJq7UkALfI022FWscCQuQW.jpg"),
            ],
        },
        {
            id: "michael-jackson",
            name: "Michael Jackson",
            note: "The Billie Jean light-up floor",
            swatch: "conic-gradient(#fff 0 25%,#000 0 50%,#ffd76a 0 75%,#000 0)",
            color: "#070707",
            tagline: "Who's bad?",
            art: `<div class="mj-floor">${Array.from({ length: 28 }, (_, i) => `<i style="--i:${i}"></i>`).join("")}</div>`,
            photos: [
                still("Michael", "/xBT0oNq6rsTFv4SxG5uGRIEOrq6.jpg"),
                still("Michael", "/q4rkoLp1k5jReEkt21rqMt0oOzO.jpg"),
                still("Moonwalker", "/zfjctqn7bQaiqRrQeefUm9UQL38.jpg"),
                still("This Is It", "/vOEGRBIQhITwOKBje1DXMuo9bJe.jpg"),
                still("This Is It", "/5628NbgqDl6wgQ3XNfYbFE7qxnV.jpg"),
            ],
        },
        {
            id: "shrek",
            name: "Shrek",
            note: "Far Far Away, by way of the swamp",
            swatch: "radial-gradient(circle at 50% 60%,#a4c639 0 45%,#4a3520 47%)",
            color: "#1b2410",
            tagline: "Ogres are like onions",
            art: "",
            photos: [
                still("Shrek", "/bNTHSd3UqqLzIVwbDOGPnx3ScfF.jpg"),
                still("Shrek 2", "/wD44moEofk0EZyFxLQItuwdGsvV.jpg"),
                still("Shrek 2", "/iaNoLnnpQb5SNxGc4bkQmdCvEdG.jpg"),
                still("Shrek Forever After", "/zdPqze9Ul0bKwgjnkJccRNoblSX.jpg"),
                still("Shrek", "/sRvXNDItGlWCqtO3j6wks52FmbD.jpg"),
            ],
        },
        {
            id: "silent-film",
            name: "Silent era",
            note: "1920s black and white, all shadows",
            swatch: "linear-gradient(135deg,#f2f2f2 0 50%,#000 50%)",
            color: "#000000",
            tagline: "Ladies and gentlemen, please be silent",
            art: `<div class="sf-blinds"></div><div class="sf-scratches"><i></i><i></i></div>`,
            photos: [
                still("Metropolis", "/r8pUcom5Mw8igtBpj3AHSAUvH0R.jpg"),
                still("Metropolis", "/rnN9yJfwso6JA64wIPqK1m6K6e1.jpg"),
                still("Nosferatu", "/u06SympEEMb7pLhR9W3tvydHT9L.jpg", "30% 30%"),
                still("Nosferatu", "/4ZqNwp5BiQ2hK0dMjqMYRQeVJZ9.jpg"),
                still("The Cabinet of Dr. Caligari", "/mk2m1sOMEFeaS1iCwcEksqoVLYW.jpg"),
                still("Safety Last!", "/xQV1wNUu0W5hPR8rEvQYobpedJK.jpg", "75% 30%"),
            ],
        },
        {
            id: "sonic",
            name: "Sonic",
            note: "The films, rings and all",
            swatch: "radial-gradient(circle,#1e5bd8 0 40%,#ffd21f 42% 56%,#1e5bd8 58%)",
            color: "#0d1f4a",
            tagline: "Gotta go fast",
            art: `<div class="sn-rings">${Array.from({ length: 7 }, (_, i) => `<i style="--i:${i}"></i>`).join("")}</div><div class="sn-checker"></div>`,
            photos: [
                still("Sonic the Hedgehog 2", "/lrP1TQf3stZveNEyviUUcSh8HLA.jpg", "50% 22%"),
                still("Sonic the Hedgehog 3", "/noPEm6Vu9Lm6QUdTGLOyRgk4M6s.jpg"),
                still("Sonic the Hedgehog", "/uNufPcKfoflGwErIz12d0fPP8gl.jpg"),
            ],
        },
        {
            id: "shadow",
            name: "Shadow",
            note: "The Ultimate Lifeform, in black and red",
            swatch: "linear-gradient(135deg,#0c0a0b 0 42%,#e0141f 42% 62%,#0c0a0b 62%)",
            color: "#0a0607",
            tagline: "I am the Ultimate Lifeform",
            art: "",
            photos: [
                still("Sonic the Hedgehog 3", "/ehPTUcZhfAx88jYDtJL8CN0KNO3.jpg", "50% 47%"),
                still("Sonic the Hedgehog 3", "/rpjabszD9TkVwMayoQMDUzhgf2s.jpg", "50% 53%"),
                still("Sonic the Hedgehog 3", "/rRLQRYOkAPKqs2mL4IYKdntwUgr.jpg", "50% 57%"),
                still("Sonic the Hedgehog 3", "/2TTRThZhiWPg9BzOwL72QfcMk4e.jpg", "50% 36%"),
            ],
        },
    ];

    const byId = (id) => THEMES.find((t) => t.id === id);

    function saved() {
        const fromUrl = byId(new URLSearchParams(location.search).get(KEY));
        if (fromUrl) return fromUrl.id;
        try {
            return byId(localStorage.getItem(KEY))?.id ?? "house";
        } catch {
            return "house";
        }
    }

    let current = saved();

    function applyArt(theme) {
        const photo = theme.photos[Math.floor(Math.random() * theme.photos.length)];
        const photoHtml = !photo ? "" : `<img class="hero-photo" src="${photo.src}"${photo.srcset ? ` srcset="${photo.srcset}" sizes="100vw"` : ""}${photo.pos ? ` style="object-position:${photo.pos}"` : ""} alt="" decoding="async"><div class="hero-shade"></div>`;
        document.querySelectorAll(".hero-art").forEach((el) => (el.innerHTML = photoHtml + (typeof theme.art === "function" ? theme.art() : theme.art)));
        const tagline = document.getElementById("heroTagline");
        if (tagline) tagline.textContent = theme.tagline;
        const credit = document.getElementById("photoCredit");
        if (credit)
            credit.innerHTML = !photo
                ? theme.credit ?? ""
                : photo.credit ??
                `Still from ${photo.film} via <a class="link" href="https://www.themoviedb.org/" target="_blank" rel="noopener">TMDB</a>`;
        document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.color);
    }

    function apply(id) {
        const theme = byId(id) ?? THEMES[0];
        current = theme.id;
        try {
            localStorage.setItem(KEY, theme.id);
        } catch {
            // storage unavailable: the theme lasts until the page is closed
        }

        let link = document.getElementById("themeCss");
        if (theme.id === "house") {
            link?.remove();
            delete document.documentElement.dataset.theme;
        } else {
            if (!link) {
                link = document.createElement("link");
                link.rel = "stylesheet";
                link.id = "themeCss";
                document.head.appendChild(link);
            }
            const href = `css/themes/${theme.id}.css${v ? `?v=${v}` : ""}`;
            if (link.getAttribute("href") !== href) link.setAttribute("href", href);
            document.documentElement.dataset.theme = theme.id;
        }
        applyArt(theme);
        renderPicker();
    }

    // ---------- picker ----------

    function renderPicker() {
        const slot = document.getElementById("themeSlot");
        if (!slot) return;
        const theme = byId(current);
        slot.innerHTML = `
            <div class="theme-picker">
                <button type="button" class="theme-button" aria-haspopup="menu" aria-expanded="false" data-theme-button>
                    <span class="swatch" style="background:${theme.swatch}"></span>
                    <span><span class="sr-only">Theme: </span>${theme.name}</span>
                </button>
                <div class="theme-menu hidden" role="menu" aria-label="Theme">
                    ${THEMES.map(
                        (t) => `
                        <button type="button" role="menuitemradio" aria-checked="${t.id === current}" data-theme-id="${t.id}">
                            ${t.thumb || t.photos.length ? `<img class="theme-thumb${t.thumb ? " is-logo" : ""}" src="${t.thumb ?? t.photos[0].thumb}" alt="" loading="lazy">` : `<span class="theme-thumb" style="${t.thumbStyle ?? `background:${t.swatch}`}"></span>`}
                            <span><span class="theme-name">${t.name}</span><span class="theme-note">${t.note}</span></span>
                        </button>`,
                    ).join("")}
                </div>
            </div>`;

        const button = slot.querySelector("[data-theme-button]");
        const menu = slot.querySelector(".theme-menu");
        const items = [...menu.querySelectorAll("[data-theme-id]")];
        const setOpen = (open) => {
            menu.classList.toggle("hidden", !open);
            button.setAttribute("aria-expanded", String(open));
            if (open) (items.find((i) => i.getAttribute("aria-checked") === "true") ?? items[0]).focus();
        };

        button.onclick = (e) => {
            e.stopPropagation();
            setOpen(menu.classList.contains("hidden"));
        };
        items.forEach((item) => {
            item.onclick = () => {
                apply(item.dataset.themeId);
                document.querySelector("[data-theme-button]")?.focus();
            };
        });
        menu.addEventListener("keydown", (e) => {
            const i = items.indexOf(document.activeElement);
            if (e.key === "ArrowDown") items[(i + 1) % items.length].focus();
            else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length].focus();
            else if (e.key === "Escape") {
                setOpen(false);
                button.focus();
            } else return;
            e.preventDefault();
            e.stopPropagation();
        });
    }

    document.addEventListener("click", (e) => {
        const slot = document.getElementById("themeSlot");
        const menu = slot?.querySelector(".theme-menu");
        if (menu && !slot.contains(e.target) && !menu.classList.contains("hidden")) {
            menu.classList.add("hidden");
            slot.querySelector("[data-theme-button]")?.setAttribute("aria-expanded", "false");
        }
    });

    applyArt(byId(current));
    renderPicker();

    window.Theme = { list: THEMES, get current() { return current; }, apply };
})();
