using System;
using System.Collections.Generic;
using System.Linq;

namespace Lasso.Windows.Core;

/// <summary>A half-open range of UTF-16 units, as the server and the Mac app count text.</summary>
public readonly record struct TextRange(int Start, int End)
{
    public int Length => End - Start;
    public bool IsEmpty => End <= Start;
}

/// <summary>
/// Where an accepted phrase is, kept as the phrase and the text either side of
/// it rather than a bare offset. A phrase that cannot be found confidently is
/// unresolved instead of being attached to another occurrence.
/// Mirrors desktop/DependencyReference.swift.
/// </summary>
public sealed record TextAnchor(string Text, string PrefixContext, string SuffixContext, int ApproximateOffset)
{
    public const int ContextLength = 48;

    public static TextAnchor? Make(string document, TextRange range, int documentOffset = 0)
    {
        if (range.Start < 0 || range.End > document.Length || range.IsEmpty || documentOffset < 0) return null;
        var prefixStart = Math.Max(0, range.Start - ContextLength);
        var suffixEnd = Math.Min(document.Length, range.End + ContextLength);
        return new(document[range.Start..range.End], document[prefixStart..range.Start],
            document[range.End..suffixEnd], documentOffset + range.Start);
    }
}

public enum AnchorFailure { None, TextMissing, Ambiguous }

public readonly record struct AnchorResolution(TextRange Range, AnchorFailure Failure)
{
    public bool IsResolved => Failure == AnchorFailure.None;
}

public static class TextAnchorResolver
{
    /// <summary>Matching context characters needed before a repeated phrase is trusted.</summary>
    private const int MinimumEvidence = 3;
    /// <summary>Position may only decide while the remembered offset is still plausible…</summary>
    private const int MaximumDrift = 200;
    /// <summary>…and one candidate is clearly nearer than the next.</summary>
    private const int ProximityMargin = 8;

    public static AnchorResolution Resolve(TextAnchor anchor, string document)
    {
        var length = anchor.Text.Length;
        if (length == 0) return new(default, AnchorFailure.TextMissing);
        var occurrences = Indices(anchor.Text, document);
        if (occurrences.Count == 0) return new(default, AnchorFailure.TextMissing);
        if (occurrences.Count == 1) return Found(occurrences[0], length);

        var scored = occurrences.Select(start => (Start: start,
            Score: CommonSuffixLength(anchor.PrefixContext, document, start)
                + CommonPrefixLength(anchor.SuffixContext, document, start + length))).ToArray();
        var best = scored.Max(item => item.Score);
        var rivals = scored.Where(item => item.Score == best).ToArray();
        if (rivals.Length == 1 && best >= MinimumEvidence) return Found(rivals[0].Start, length);

        var byDistance = rivals.Select(item => (item.Start, Distance: Math.Abs(item.Start - anchor.ApproximateOffset)))
            .OrderBy(item => item.Distance).ToArray();
        if (byDistance[0].Distance <= MaximumDrift)
        {
            var runnerUp = byDistance.Length > 1 ? byDistance[1].Distance : int.MaxValue;
            if (runnerUp - byDistance[0].Distance >= ProximityMargin) return Found(byDistance[0].Start, length);
        }
        return new(default, AnchorFailure.Ambiguous);
    }

    private static AnchorResolution Found(int start, int length) => new(new(start, start + length), AnchorFailure.None);

    public static List<int> Indices(string needle, string haystack)
    {
        var found = new List<int>();
        if (needle.Length == 0) return found;
        for (var index = haystack.IndexOf(needle, StringComparison.Ordinal); index >= 0;
             index = index + 1 <= haystack.Length ? haystack.IndexOf(needle, index + 1, StringComparison.Ordinal) : -1)
            found.Add(index);
        return found;
    }

    private static int CommonSuffixLength(string context, string document, int end)
    {
        var count = 0;
        while (count < context.Length && end - count - 1 >= 0 && context[^(count + 1)] == document[end - count - 1]) count++;
        return count;
    }

    private static int CommonPrefixLength(string context, string document, int start)
    {
        var count = 0;
        while (count < context.Length && start + count < document.Length && context[count] == document[start + count]) count++;
        return count;
    }
}
