using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace Lasso.Windows.Core;

/// <summary>A folder's colour: one of six presets, or any the person picked. Mirrors DirectoryToggleColor.</summary>
public readonly record struct FolderColor(byte R, byte G, byte B)
{
    public static readonly FolderColor Blue = Of(0.09, 0.49, 1.0);
    public static readonly IReadOnlyList<(string Name, FolderColor Color)> Presets =
    [
        ("Blue", Blue), ("Teal", Of(0.14, 0.72, 0.72)), ("Green", Of(0.20, 0.76, 0.39)),
        ("Orange", Of(1.0, 0.59, 0.18)), ("Pink", Of(0.94, 0.34, 0.61)), ("Purple", Of(0.66, 0.39, 0.94)),
    ];

    public static FolderColor Of(double red, double green, double blue)
    {
        static byte Unit(double value) => (byte)Math.Round(Math.Clamp(value, 0, 1) * 255);
        return new(Unit(red), Unit(green), Unit(blue));
    }

    public string Hex => $"#{R:X2}{G:X2}{B:X2}";
    public string Title { get { var own = this; return Presets.FirstOrDefault(preset => preset.Color == own).Name ?? Hex; } }

    public static FolderColor? Parse(string? hex) => hex is { Length: 7 } && hex[0] == '#' &&
        int.TryParse(hex.AsSpan(1), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var rgb)
        ? new((byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb) : null;

    public (double Hue, double Saturation, double Brightness) Hsb
    {
        get
        {
            double r = R / 255.0, g = G / 255.0, b = B / 255.0, high = Math.Max(r, Math.Max(g, b)), range = high - Math.Min(r, Math.Min(g, b));
            var hue = range == 0 ? 0 : high == r ? (g - b) / range : high == g ? 2 + (b - r) / range : 4 + (r - g) / range;
            hue /= 6;
            return (hue < 0 ? hue + 1 : hue, high == 0 ? 0 : range / high, high);
        }
    }

    public static FolderColor FromHsb(double hue, double saturation, double brightness)
    {
        var sector = (hue >= 1 ? 0 : Math.Max(0, hue)) * 6;
        var index = (int)sector;
        var fraction = sector - index;
        double v = brightness, p = v * (1 - saturation), q = v * (1 - saturation * fraction), t = v * (1 - saturation * (1 - fraction));
        return index switch { 0 => Of(v, t, p), 1 => Of(q, v, p), 2 => Of(p, v, t), 3 => Of(p, q, v), 4 => Of(t, p, v), _ => Of(v, p, q) };
    }

    /// <summary>The palette's nine shades of a hue, light to dark.</summary>
    public static readonly (double Saturation, double Brightness)[] Shades =
        [(0.10, 1.0), (0.25, 1.0), (0.42, 0.97), (0.60, 0.93), (0.78, 0.88), (0.88, 0.74), (0.92, 0.58), (0.94, 0.43), (0.95, 0.28)];

    public double Luminance
    {
        get
        {
            static double Linear(byte unit) { var c = unit / 255.0; return c <= 0.04045 ? c / 12.92 : Math.Pow((c + 0.055) / 1.055, 2.4); }
            return 0.2126 * Linear(R) + 0.7152 * Linear(G) + 0.0722 * Linear(B);
        }
    }

    public double Contrast(FolderColor other)
    {
        double a = Luminance, b = other.Luminance;
        return (Math.Max(a, b) + 0.05) / (Math.Min(a, b) + 0.05);
    }

    /// <summary>Black or white, whichever reads better on it.</summary>
    public bool TakesDarkText => Contrast(new(0, 0, 0)) > Contrast(new(255, 255, 255));
}
