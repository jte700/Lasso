using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

// The person's own AI account, writing where they typed "\" and what they want. Nothing is sent
// anywhere until they press Tab on the pill.
internal sealed partial class Assistant
{
    private sealed class WriterSession(WriterAgent agent, AutomationReader.Snapshot field)
    {
        public readonly CancellationTokenSource Stop = new();
        public readonly List<WriterPiece> Pending = [];
        public readonly List<WrittenCitation> Citations = [];
        public readonly List<string> References = [];
        public WriterAgent Agent => agent;
        public AutomationReader.Snapshot Expected = field;
        public int DocumentStart;
        public string Prompt = "", Written = "";
        public string? Failure;
        public bool Writing, Finished, Retried;
    }

    private static readonly TimeSpan PreparedFor = TimeSpan.FromMinutes(8);
    private WriterPill writerPill = null!;
    private (WriterPrompt Prompt, AutomationReader.Snapshot Field)? offered;
    private WriterSession? session;
    private DateTime preparedAt;

    private void BuildWriter() => writerPill = new();

    // MARK: Choosing a writer

    private void ChooseWriter(int index)
    {
        if (!writers.Choose(index)) return;
        HostSettings.Current.Update(settings => settings.WriterAgent = writers.ChosenId);
        WithdrawWriterPrompt();
        if (writers.Writer is not { } agent) return;
        tips.Learned(FeatureTip.Writer);
        _ = PrepareWriter(agent, sayWhy: true);
    }

    /// <summary>Only the AI apps this PC has are offered.</summary>
    private async Task RefreshWriters()
    {
        try
        {
            var answer = await api.GetAsync("api/writing/agents", default, 5);
            var installed = answer.Items("agents").Where(agent => agent.Bool("available") == true).Select(agent => agent.Str("id")).OfType<string>().ToHashSet();
            if (scopePill.OnWriters || !writers.Offer(installed)) return;
            scopePill.WriterIndex = writers.ChosenIndex;
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
    }

    private async Task PrepareWriter(WriterAgent agent, bool sayWhy = false)
    {
        if (!sayWhy && DateTime.UtcNow - preparedAt < PreparedFor) return;
        preparedAt = DateTime.UtcNow;
        try
        {
            var answer = await api.PostAsync($"api/writing/agents/{agent.Id}/prepare");
            if (answer.Bool("ready") != false || answer.Str("message") is not { } problem) return;
            preparedAt = DateTime.UtcNow.AddSeconds(30) - PreparedFor;
            if (sayWhy && session == null) writerPill.Fail(problem, agent, caret);
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
    }

    // MARK: The pill

    private bool OffersWriterPrompt(AutomationReader.Snapshot seen)
    {
        if (session != null) return false;
        if (writers.Writer is not { } agent || WriterPrompt.Find(seen.Before) is not { } prompt) { WithdrawWriterPrompt(); return false; }
        Hide();
        context = seen;
        caret = seen.CaretBounds;
        offered = (prompt, seen);
        writerPill.Offer(agent, caret);
        _ = PrepareWriter(agent);
        Publish();
        return true;
    }

    private void WithdrawWriterPrompt()
    {
        if (offered == null) return;
        offered = null;
        if (session == null) writerPill.Hide();
    }

    private void DismissWriterPrompt()
    {
        if (offered is { } prompt) { escapeQuiet.Escaped(prompt.Field.Before, throughSentence: true); escapedEditor = prompt.Field.Editor; }
        Dismiss();
    }

    // MARK: Writing

    private async Task WritePrompt()
    {
        if (session != null || offered is not { } prompt || writers.Writer is not { } agent) return;
        var own = session = new(agent, prompt.Field);
        offered = null;
        Hide();
        undoable = null;
        writerPill.Think(agent, prompt.Field.CaretBounds);
        Publish();
        if (await reader.CaptureAsync() is not { } fresh || !AutomationReader.SameElement(fresh, prompt.Field) || WriterPrompt.Find(fresh.Before) is not { } found)
        { EndWriter(own, "The prompt is no longer at the caret."); return; }
        var typed = fresh.Before[^found.Length..];
        var erase = new CompletionPlan(new(fresh.Before.Length - found.Length, fresh.Before.Length), typed, "", null);
        MarkOwnWrite();
        var (erased, _) = await reader.WriteAsync(fresh, erase, () => ReferenceEquals(session, own));
        MarkOwnWrite();
        if (erased == null) { EndWriter(own, "Lasso could not write in this field."); return; }
        own.Prompt = typed;
        own.Expected = erased.After;
        // Escape while the prompt was being erased: it goes back.
        if (!ReferenceEquals(session, own)) { await RestorePrompt(own); return; }
        writerPill.MoveTo(erased.After.CaretBounds);
        await Listen(own, found.Instruction);
    }

    private async Task Listen(WriterSession own, string instruction)
    {
        try
        {
            var body = new Dictionary<string, object> { ["agent"] = own.Agent.Id!, ["prompt"] = instruction };
            if (scope.ChosenProjectId is { } only) body["onlyProjectId"] = only;
            await using var stream = await api.StreamAsync("api/writing", body, own.Stop.Token);
            using var lines = new StreamReader(stream);
            while (!own.Finished && await lines.ReadLineAsync(own.Stop.Token) is { } line)
            {
                if (!ReferenceEquals(session, own)) return;
                if (line.Length > 0) Hear(own, line);
            }
            if (!own.Finished) { own.Failure = "The writer stopped answering."; own.Finished = true; }
        }
        catch (OperationCanceledException) when (own.Stop.IsCancellationRequested) { return; }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            own.Pending.Clear();
            own.Failure = error is ApiException ? error.Message : "The writer stopped answering.";
            own.Finished = true;
        }
        await WriteNext(own);
    }

    private void Hear(WriterSession own, string line)
    {
        JsonElement json;
        try { using var document = JsonDocument.Parse(line); json = document.RootElement.Clone(); } catch (JsonException) { return; }
        switch (json.Str("type"))
        {
            case "status":
                if (own.Written.Length == 0 && !own.Writing && own.Pending.Count == 0) writerPill.Lookup(json.Str("status") ?? "", json.Str("detail") ?? "");
                return;
            case "text" when json.Str("text") is { } text: own.Pending.Add(new(text)); break;
            case "cite" when json.Str("text") is { } text: own.Pending.Add(new(text, WriterSource.Parse(json.Get("source")))); break;
            case "done": own.Finished = true; return;
            case "error":
                own.Pending.Clear();
                own.Failure = json.Str("message") ?? "The writer could not answer.";
                own.Finished = true;
                return;
            default: return;
        }
        _ = WriteNext(own);
    }

    /// <summary>Writes what has arrived, one batch at a time, each checked in the field before the next.</summary>
    private async Task WriteNext(WriterSession own)
    {
        if (!ReferenceEquals(session, own) || own.Writing) return;
        var batch = WriterPiece.Batch(own.Pending, own.Finished);
        var text = string.Concat(batch.Select(piece => piece.Text));
        if (text.Length == 0) { if (own.Finished) EndWriter(own, own.Failure); return; }
        own.Writing = true;
        if (own.Written.Length == 0) writerPill.Hide();
        AutomationReader.Written? written = null;
        AutomationReader.Snapshot? now = null;
        BorrowedClipboard? clipboard = null;
        try
        {
            var before = own.Expected;
            await ModifiersReleased();
            clipboard = Borrow(text);
            MarkOwnWrite();
            (written, _) = await reader.WriteAsync(before, new(new(before.Before.Length, before.Before.Length), "", text, null), () => ReferenceEquals(session, own), Paste(clipboard, before.Foreground));
            MarkOwnWrite();
            now = written?.After ?? await reader.CaptureAsync();
        }
        catch (Exception error) when (error is ExternalException or InvalidOperationException) { }
        finally { if (clipboard != null) await clipboard.RestoreAsync(); }
        own.Writing = false;
        if (now == null || !AutomationReader.SameElement(now, own.Expected)) { EndWriter(own, "The writer stopped: the text field changed."); return; }
        if (written != null || Holds(text, now.Before))
        {
            var start = own.Written.Length;
            own.Written += text;
            own.Retried = false;
            own.DocumentStart = written?.DocumentStart ?? 0;
            own.Citations.AddRange(WrittenCitation.Of(batch, start));
            Link(own, start, now.Before, own.DocumentStart);
        }
        else if (!own.Retried && AutomationReader.Same(now, own.Expected)) { own.Retried = true; own.Pending.InsertRange(0, batch); }
        else { EndWriter(own, "The writer stopped: the text was changed while it wrote."); return; }
        own.Expected = now;
        if (ReferenceEquals(session, own)) await WriteNext(own);
    }

    /// <summary>An editor may restyle what is written, so its first and last words standing in the field are enough.</summary>
    private static bool Holds(string text, string field)
    {
        var words = System.Text.RegularExpressions.Regex.Matches(text, @"[\p{L}\p{N}]+");
        if (words.Count == 0) return false;
        var reach = Math.Min(field.Length, text.Length + text.Length / 4 + 16);
        var tail = field[^reach..];
        var first = tail.IndexOf(words[0].Value, StringComparison.Ordinal);
        return first >= 0 && tail.IndexOf(words[^1].Value, first, StringComparison.Ordinal) >= 0;
    }

    private List<string> Link(WriterSession own, int start, string field, int documentStart, int typedAfter = 0)
    {
        var made = new List<string>();
        var waiting = own.Citations.Where(citation => !citation.Linked && citation.Range.Start >= start).ToArray();
        if (waiting.Length == 0) return made;
        var found = CitationPlacement.Ranges(waiting.Select(citation => new TextRange(citation.Range.Start - start, citation.Range.End - start)).ToArray(), own.Written[start..], field, typedAfter);
        for (var i = 0; i < waiting.Length; i++)
        {
            if (found[i] is not { } range || TextAnchor.Make(field, range, documentStart) is not { } anchor) continue;
            var source = waiting[i].Source;
            var id = AddReference(own.Expected, anchor, new() { InsertText = anchor.Text, ObjectId = source.ObjectId, VersionId = source.VersionId, SnapshotId = source.SnapshotId, ProjectId = source.ProjectId ?? "",
                Label = source.Label, Detail = source.ValueText ?? source.Location, Path = source.Path, Location = source.Location });
            waiting[i].Linked = true;
            own.References.Add(id);
            made.Add(id);
        }
        return made;
    }

    /// <summary>Citations an editor was still laying out are looked for again.</summary>
    private async Task LinkRemaining(WriterSession own)
    {
        foreach (var delay in new[] { 0.3, 1.0, 2.5 })
        {
            if (own.Citations.Find(citation => !citation.Linked) is not { } first) return;
            await Task.Delay(TimeSpan.FromSeconds(delay));
            if (disposed || await reader.CaptureAsync() is not { } seen || !AutomationReader.SameElement(seen, own.Expected)) continue;
            var made = Link(own, Math.Max(0, first.Range.Start - 200), seen.Before, seen.ReachesStart ? 0 : own.DocumentStart, 64);
            if (made.Count > 0 && undoable is { } answer && answer.Inserted == own.Written)
                undoable = answer with { ReferenceId = answer.ReferenceId ?? made[0], FurtherReferenceIds = [.. answer.FurtherReferenceIds, .. made] };
        }
    }

    private void StopWriter() { if (session is { } own) { own.Pending.Clear(); EndWriter(own, null); } }

    private void EndWriter(WriterSession own, string? why)
    {
        if (!ReferenceEquals(session, own)) return;
        session = null;
        own.Stop.Cancel();
        var nothing = own.Written.Length == 0 && !own.Writing;
        if (why != null) writerPill.Fail(why, own.Agent, own.Expected.CaretBounds);
        else if (nothing && own.Finished) writerPill.Fail($"{own.Agent.Title} wrote nothing for that.", own.Agent, own.Expected.CaretBounds);
        else writerPill.Hide();
        if (nothing) _ = RestorePrompt(own);
        if (own.Written.Length > 0)
        {
            undoable = new(own.Expected.Editor, own.DocumentStart + own.Expected.Before.Length, own.Written, own.Prompt) { ReferenceId = own.References.FirstOrDefault(), FurtherReferenceIds = [.. own.References.Skip(1)] };
            RecordAnswer(own);
            _ = LinkRemaining(own);
        }
        Publish();
    }

    private async Task RestorePrompt(WriterSession own)
    {
        if (own.Prompt.Length == 0) return;
        MarkOwnWrite();
        await reader.WriteAsync(own.Expected, new(new(own.Expected.Before.Length, own.Expected.Before.Length), "", own.Prompt, null), () => enabled && !disposed);
        MarkOwnWrite();
    }

    private void RecordAnswer(WriterSession own)
    {
        var field = own.Expected.Before;
        TextAnchor? anchor = null;
        if (field.Length >= own.Written.Length && CompletionTransaction.Equivalent(field.AsSpan(field.Length - own.Written.Length), own.Written))
            anchor = TextAnchor.Make(field, new(field.Length - own.Written.Length, field.Length), own.DocumentStart);
        var instruction = own.Prompt.TrimStart('\\', ' ');
        marks.RecordWritten("writer", own.Agent.Title, $"agent:{own.Agent.Id}", "Lasso’s writer", instruction.Length == 0 ? null : instruction, own.Written, anchor,
            AppOf(own.Expected.Foreground) ?? "", DocumentIdentity.Of(AssistNative.WindowTitle(own.Expected.Foreground)));
    }
}
