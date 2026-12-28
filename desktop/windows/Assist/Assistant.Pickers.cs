using System;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Media.Imaging;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

// Choosing the exact words, cells or source from a document's own window.
internal sealed partial class Assistant
{
    private PassagePicker passages = null!;
    private SheetPicker sheets = null!;
    private ShareComposer composer = null!;
    private SourceChooser chooser = null!;

    private void BuildPickers()
    {
        passages = new(api);
        sheets = new(api);
        composer = new(api);
        chooser = new(api);
        passages.Closed2 += Publish;
        sheets.Closed2 += Publish;
        composer.Closed2 += Publish;
    }

    /// <summary>The card steps aside for a picker, and nothing asked for it may come back over it.</summary>
    private void StepAside()
    {
        generation++;
        debounce.Stop();
        messageTimer.Stop();
        CancelPrediction();
        ghost.Withdraw();
        card.Conceal();
    }

    private bool OpenPassagePicker(Suggestion row)
    {
        if (context is not { } field || row.PassageObjectId == null) return false;
        var back = view with { Popup = CardPopup.Suggestions, Words = null };
        StepAside();
        passages.Open(row, field.Before, caret, pick => InsertPick(row, pick, field, link: false), pick => InsertPick(row, pick, field, link: true), () => Restore(back, field));
        Publish();
        return true;
    }

    private void InsertPick(Suggestion row, PassagePick pick, AutomationReader.Snapshot field, bool link)
    {
        context = field;
        feedbackDismissed = false;
        if (PassageInsertion.Plan(pick.Body, pick.Citation, pick.Quoted, field.Before, pick.Replacing) is not { } plan ||
            CompletionReplacement.Capture(plan.Replaced.Start, plan.Replaced.End, field.Before) is not { } replacement) { Flash("Could not insert here.", "Nothing was changed."); return; }
        var chosen = row with
        {
            InsertText = plan.Text, Replacement = replacement, JoinsTyping = true, SentenceContinuation = false, StartsMidLine = false,
            OpensPassagePicker = false, FromPassagePicker = true, ObjectId = row.PassageObjectId, VideoTime = pick.VideoTime ?? row.VideoTime,
        };
        if (link) BeginShare(chosen); else InsertPlain(chosen);
    }

    private bool OpenSheetPicker(Suggestion row)
    {
        if (context is not { } field || (row.ObjectId ?? row.UsageObjectId) == null) return false;
        var back = view with { Popup = CardPopup.Suggestions, Words = null };
        StepAside();
        sheets.Open(row, caret, (picture, _) => { var done = InsertPicture(row, picture, field); }, () => Restore(back, field));
        Publish();
        return true;
    }

    /// <summary>Pastes a picture of the cells over the words that found them. Editors hold a picture as one character, or none they will show.</summary>
    private async Task InsertPicture(Suggestion row, BitmapSource picture, AutomationReader.Snapshot field)
    {
        undoable = null;
        Hide();
        context = field;
        caret = field.CaretBounds;
        feedbackDismissed = false;
        inserting = true;
        Publish();
        BorrowedClipboard? clipboard = null;
        var (landed, wrote) = (false, false);
        var moved = false;
        try
        {
            var fresh = await reader.CaptureAsync();
            moved = fresh == null || !AutomationReader.Same(fresh, field);
            if (!moved && await ModifiersReleased())
            {
                clipboard = BorrowedClipboard.Picture(picture);
                MarkOwnWrite();
                (landed, wrote) = await reader.PastePictureAsync(field, SheetDocument.TypedTrigger(row.Replacement, field.Before), () => enabled && !disposed, Paste(clipboard, field.Foreground)!);
                MarkOwnWrite();
            }
        }
        catch (Exception error) when (error is ExternalException or InvalidOperationException) { }
        inserting = false;
        if (landed) { RecordUsage(row, "accept"); tips.Learned(FeatureTip.Typing); }
        else if (moved) Flash("The insertion point changed. Nothing was inserted.");
        else if (wrote) Flash("This app may not take pictures.", "Press Ctrl+Z if your words changed.");
        else Flash("Could not insert here.", "Nothing was changed.");
        Publish();
        if (clipboard != null) await clipboard.RestoreAsync();
    }

    /// <summary>Any source in the library, chosen by hand, as the card's only row.</summary>
    private void ChooseSource(bool allDocuments)
    {
        if (context is not { } field) return;
        var back = view with { Popup = CardPopup.Suggestions, Words = null };
        var current = view.Current;
        var replacement = current?.Replacement ?? new CompletionReplacement(field.Before.Length, "");
        Hide();
        chooser.Open(allDocuments ? null : current?.ProjectId, allDocuments ? null : current?.Path, chosen =>
        {
            context = field;
            caret = field.CaretBounds;
            if (chosen is not { } source || source.Str("id") is not { } id || source.Str("projectId") is not { } project || !projects.Contains(project)) { Restore(back, field); return; }
            var label = source.Str("label") ?? "Source";
            var value = source.Str("valueText");
            var sheet = System.IO.Path.GetExtension(source.Str("path") ?? "").ToLowerInvariant() is ".xlsx" or ".xlsm" or ".xls" or ".csv" or ".tsv";
            Show([new Suggestion
            {
                InsertText = source.Str("objectType") == "DATASET_VALUE" ? value ?? label : label, Label = label, Detail = value ?? "", Path = source.Str("path") ?? "", Location = PredictionParser.Location(source),
                Replacement = replacement, ObjectId = id, VersionId = source.Str("versionId"), SnapshotId = source.Str("snapshotId"), UsageObjectId = id, ProjectId = project,
                TableNavigable = sheet || source.Get("anchor").Str("kind") is "table-row" or "table-cell", SheetPickable = sheet,
            }], 0);
        });
        Publish();
    }
}
