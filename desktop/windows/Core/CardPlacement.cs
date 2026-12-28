using System;

namespace Lasso.Windows.Core;

/// <summary>Where the card goes beside the caret, in screen pixels with y growing downwards. Mirrors CaretCardPlacement.</summary>
public readonly record struct CardPlacement(double Left, double Top, bool PointerAtTop, double PointerX)
{
    /// <param name="scale">Screen pixels to one of the card's units.</param>
    /// <remarks>
    /// Above the caret by preference, so the card never covers the line being typed or those after it.
    /// It drops below only when there is no room above and more below. The pointer, not the card's edge, sits at the caret.
    /// </remarks>
    public static CardPlacement Beside(double caretX, double caretTop, double caretBottom, double width, double height,
        double areaLeft, double areaTop, double areaRight, double areaBottom, double scale = 1)
    {
        double gap = 2 * scale, inset = 32 * scale;
        double above = caretTop - gap - areaTop, below = areaBottom - caretBottom - gap;
        var under = above < height && below > above;
        var top = Math.Max(areaTop, Math.Min(under ? caretBottom + gap : caretTop - gap - height, areaBottom - height));
        var left = Math.Max(areaLeft, Math.Min(caretX - 84 * scale, areaRight - width));
        return new(left, top, under, Math.Clamp(caretX - left, inset, Math.Max(inset, width - inset)));
    }
}
