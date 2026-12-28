namespace Movies.Api;

/// <summary>The number under a disc's barcode: EAN-13, a US disc's UPC-A (12 digits) or EAN-8.</summary>
public static class Barcode
{
    /// <summary>
    /// Its digits, without the spaces it's often printed with; null when it isn't a whole barcode (the last digit is
    /// a check on the others). js/scanner.js does the same.
    /// </summary>
    public static string? Clean(string? text)
    {
        var digits = (text ?? "").Replace(" ", "").Replace("-", "");
        if (digits.Length is not (8 or 12 or 13) || !digits.All(char.IsAsciiDigit)) return null;
        var code = digits.PadLeft(13, '0');
        var sum = code.Take(12).Select((c, i) => (c - '0') * (i % 2 == 0 ? 1 : 3)).Sum();
        return (10 - sum % 10) % 10 == code[12] - '0' ? digits : null;
    }
}
