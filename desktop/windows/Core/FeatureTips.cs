using System;
using System.Collections.Generic;
using System.Linq;

namespace Lasso.Windows.Core;

/// <summary>One-time tips, each shown when it is first useful. Mirrors FeatureTips.swift.</summary>
public enum FeatureTip { Typing, Writer, Folders, Loop }

/// <param name="Keys">The keys the tip is about, as its card draws them.</param>
public sealed record TipPage(string Title, string Body, string[] Keys)
{
    public static TipPage[] Of(FeatureTip tip) => tip switch
    {
        FeatureTip.Typing => [new("Start typing, then press Tab", "Write in any app. When your files hold the next words, Lasso shows them at your cursor, and Tab puts them in.", ["Tab"])],
        FeatureTip.Writer =>
        [
            new("Write with AI, right where you type", "Start a sentence with \\ and say what you want. Tab hands it to your AI, which answers from your files and links each source.", ["\\", "Tab"]),
            new("Choose your AI with Alt+`", "Press Alt+`, then Tab for the AI writers. Pick one with the arrows and press Enter. Switch any time.", ["Alt", "`", "Tab"]),
        ],
        FeatureTip.Folders => [new("There’s a faster way", "Alt+` picks the folder suggestions come from while you type. The arrows choose one, and Enter keeps it.", ["Alt", "`"])],
        _ => [new("Open The Loop from anywhere", "Ctrl+Shift+L brings up everything Lasso has read and what changed, without going to the taskbar.", ["Ctrl", "Shift", "L"])],
    };
}

/// <summary>Which tips were seen, and when the last one closed.</summary>
public sealed class TipLedger(IEnumerable<string> seen, Action<List<string>> save)
{
    private static readonly TimeSpan Quiet = TimeSpan.FromSeconds(20);
    private readonly HashSet<string> seen = [.. seen];
    public DateTime? ClosedAt { get; set; }
    public bool HasSeen(FeatureTip tip) => seen.Contains(tip.ToString());
    public bool MarkSeen(FeatureTip tip) { if (!seen.Add(tip.ToString())) return false; save([.. seen.Order()]); return true; }
    public void Reset() { seen.Clear(); ClosedAt = null; save([]); }
    /// <summary>The writer's tip waits for the first one to be read and for a quiet moment.</summary>
    public bool Offers(FeatureTip tip, DateTime now) => !HasSeen(tip) && (tip != FeatureTip.Writer || HasSeen(FeatureTip.Typing) && (ClosedAt == null || now - ClosedAt >= Quiet));
}
