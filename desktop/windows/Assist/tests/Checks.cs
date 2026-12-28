using Lasso.Windows.Core;

/// <summary>The checks' bookkeeping. Every failure is listed, so one broken rule does not hide the next.</summary>
static class Checks
{
    private static int count;
    private static readonly List<string> Failures = [];

    public static void Check(bool condition, string what)
    {
        count++;
        if (!condition) Failures.Add(what);
    }

    /// <summary>Runs a group, so an exception in one is reported and the others still run.</summary>
    public static void Group(string name, Action checks)
    {
        try { checks(); }
        catch (Exception error) { Failures.Add($"{name}: {error.GetType().Name}: {error.Message} {error.StackTrace?.Split('\n').FirstOrDefault(line => line.Contains("tests"))?.Trim()}"); }
    }

    public static int Report()
    {
        foreach (var failure in Failures) Console.Error.WriteLine("FAIL " + failure);
        Console.WriteLine(Failures.Count == 0 ? $"Passed {count} Windows assistance logic checks." : $"{Failures.Count} of {count} checks failed.");
        return Failures.Count == 0 ? 0 : 1;
    }

    public static string Apply(CompletionPlan plan, string text) => text[..plan.Range.Start] + plan.InsertText + text[plan.Range.End..];

    /// <summary>Plans, checks, applies and verifies an insertion against a simulated host.</summary>
    public static string? Accept(string before, string insert, CompletionReplacement? replacement = null, bool separate = false)
    {
        if (CompletionTransaction.Plan(before, insert, replacement, separate) is not { } plan ||
            CompletionTransaction.Validate(plan, before) != CompletionFailure.None) return null;
        var after = Apply(plan, before);
        return CompletionTransaction.Verify(new(0, before), new(0, after), plan).Failure == CompletionFailure.None ? after : null;
    }
}
