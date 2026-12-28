using System.Text.Json;
using Lasso.Windows.Core;
using static Checks;

/// <summary>AI writers, the passage and sheet pickers, and linked phrases.</summary>
static class PickerTests
{
    public static void Run()
    {
        Group("writer", Writer);
        Group("passages", Passages);
        Group("sheets", Sheets);
        Group("references", References);
        Group("colours", Colours);
    }

    private static void Writer()
    {
        string? Ask(string text) => WriterPrompt.Find(text)?.Instruction;
        Check(Ask("\\Write a note") == "Write a note" && WriterPrompt.Find("\\Write a note")!.Length == 13, "Tab erases from the backslash to the caret");
        Check(WriterPrompt.Find("Thanks for the update. \\Summarise the budget")?.Length == 21, "a prompt can follow a sentence");
        Check(Ask("C:\\Users\\Name") == null && Ask("a \\b c") == null, "a backslash inside a sentence or a path is text");
        Check(Ask("\\") == null && Ask("\\a") == null && Ask("\\\\server\\share") == null, "nothing asked yet, or a network path, is no prompt");
        Check(WriterPrompt.Find("👍 Done. \\Thank them 🙏") is { Instruction: "Thank them 🙏", Length: 14 }, "pictures count as the editor counts them");
        Check(Ask("\\First line\nsecond") == null, "a prompt is on the caret's own line");
        var choice = new WriterChoice("gemini");
        Check(choice.Writer == null && choice.Entries.Count == 4, "a writer Lasso does not have is no choice");
        Check(choice.Choose(2) && choice.Writer?.Title == "Claude" && !choice.Choose(2) && choice.Index(0, -1) == 3, "choosing goes round");
        Check(choice.Offer(new HashSet<string> { "chatgpt" }) && choice.Entries.Count == 2 && choice.Writer == null && choice.ChosenId == "claude", "one not installed here is kept for when it is");

        var source = new WriterSource("o", "v", "s", "p", "Rent", "19,250", "Costs.xlsx", "Q3!B4");
        List<WriterPiece> pending = [new("Rent was "), new("19,250 ", source)];
        var batch = WriterPiece.Batch(pending, false);
        Check(string.Concat(batch.Select(piece => piece.Text)) == "Rent was 19,250" && pending.Single().Text == " ", "spaces wait for the words after them");
        Check(WriterPiece.Batch([new("Done \n")], true).Single().Text == "Done", "the end of an answer drops them");
        var cited = WrittenCitation.Of(batch, 10).Single();
        Check(cited.Range == new TextRange(19, 25), "a citation covers its own words");
        var spans = new[] { new TextRange(9, 15) };
        Check(CitationPlacement.Ranges(spans, "Rent was 19,250", "Note: Rent was  19,250")[0] == new TextRange(16, 22), "a citation is found past an editor's own spacing");
        Check(CitationPlacement.Ranges(spans, "Rent was 19,250", "Rent was 19,250 and then a lot more typing")[0] == null, "words elsewhere in the field are not the answer");
        Check(CitationPlacement.Ranges([new(4, 11)], "It “was 1–2” ok", "It \"was 1-2\" ok")[0] == new TextRange(4, 11), "straightened quotes and dashes still match");
        Check(CitingSentence.Around("19,250", "It rained. Rent was ", " in May. Then") == "Rent was 19,250 in May.", "a share carries its whole sentence");
    }

    private static void Passages()
    {
        using var json = JsonDocument.Parse("""
            {"document":{"name":"Notes.pdf","kind":"pdf","lineBreaks":"space","text":"Page 1\nThe outage was\ncaused by load.\nPage 2\nIt ended.","decorations":[{"start":0,"end":6},{"start":38,"end":44}],
            "places":[{"start":0,"end":37,"kind":"page","number":1},{"start":38,"end":54,"kind":"page","number":2}],"selection":{"start":7,"end":37,"trigger":{"fromEnd":6,"length":6,"text":"outage"}}}}
            """);
        var document = PassageDocument.Parse(json.RootElement)!;
        Check(document.Inserted(document.Selection!.Value) == "The outage was caused by load.", "wrapped lines are joined");
        Check(document.Inserted(new(0, document.Text.Length)) == "The outage was caused by load. It ended.", "the picker's own page labels are never inserted");
        Check(document.Citation(new(7, 37)) == "(Notes.pdf, page 1)" && document.Citation(new(7, 50)) == "(Notes.pdf, pages 1–2)", "it cites the pages covered");
        Check(PassageDocument.Numbered("slide", [4, 1, 4]) == "slides 1, 4", "slides apart are listed");
        var plan = PassageInsertion.Plan("The outage was caused by load.", "(Notes.pdf, page 1)", true, "As noted, \"the outages")!.Value;
        Check(plan.Text == "\"The outage was caused by load.\" (Notes.pdf, page 1)" && plan.Replaced == new TextRange(10, 22), "typed words and their quote are written over");
        Check(PassageInsertion.Plan("Load caused it", null, true, "During the outage", document.Trigger) is { } found && found.Replaced == new TextRange(11, 17), "words that found it are replaced where the passage says it another way");
        Check(PassageInsertion.Plan("It ended.", null, false, "Then:")!.Value is { Text: " It ended.", Replaced.Length: 0 }, "otherwise it is added after a space");
        Check(PassageInsertion.SameWord("raised", "raise") && !PassageInsertion.SameWord("bus", "bu") && PassageInsertion.Stem("studies") == "study", "word endings do not matter");
    }

    private static void Sheets()
    {
        var document = new SheetDocument("Costs.xlsx", "Q3 plan", ["Q3 plan"], ["A", "B", "C"], [(1, ["Item", "May", "June"]), (3, ["Rent", "10", ""]), (4, ["Power", "2", "3"])], 1, null, false, null);
        SheetHighlights marks = new SheetHighlights().Add(new(3, 3, 1, 1)).Add(new(4, 4, 2, 2));
        Check(document.Citation(marks.Ranges) == "(Costs.xlsx, 'Q3 plan'!B3, C4)", "it names each block of cells");
        var table = document.Table(marks.Ranges, headers: true);
        Check(table.Headed && string.Join("|", table.Cells.Select(row => string.Join(",", row))) == "May,June|10,|,3", "cells keep their places, under their headers");
        Check(!document.Table(marks.Ranges, headers: false).Headed, "headers are left out when not asked for");
        Check(marks.Undo().Ranges.Count == 1 && marks.Undo().Redo().Ranges.Count == 2 && marks.Undo().Add(new(1, 1, 0, 0)).Redo().Ranges.Count == 2, "undo and redo go block by block");
        var moved = marks.Move(1, -1, false, document).Ranges[^1];
        Check(moved == new SheetRange(3, 3, 2, 2), "arrows skip rows the sheet leaves out");
        Check(marks.Move(0, -2, true, document).Ranges[^1].A1 == "C1:C4", "Shift extends the block");
        Check(new SheetHighlights().Move(0, 1, false, document).Ranges.Single().A1 == "A1", "the first arrow starts at the first cell");
        Check(SheetDocument.IsNumber("$1,200.50") && SheetDocument.IsNumber("(12%)") && !SheetDocument.IsNumber("Q3 12"), "numbers line up right");
        Check(SheetDocument.TypedTrigger(null, "see costs")?.ExpectedText == "costs" && SheetDocument.TypedTrigger(null, "see ") == null, "the word that found the sheet is replaced");
    }

    private static void References()
    {
        ReferenceAlternative Source(string id, string text) => new(text, text, "", "a.xlsx", "A1", id, null, null, "p", id);
        var offered = ReferenceAlternative.Offered(Source("1", "Rent"), [Source("1", "Rent"), Source("2", "Rent"), Source("2", "Rental")]);
        Check(offered.Length == 3, "each other source is kept once");
        var reference = new Reference("r", "p", "1", null, null, "winword", "Report", new("rent", "", "", 0), "Rent", "", "a.xlsx", "A1", default) { Alternatives = offered };
        Check(reference.CurrentAlternative() == 0 && reference.OtherAlternatives == 2 && reference.ChangeCaption.StartsWith("2 other"), "the menu counts the others");
        Check((reference with { ShareToken = "t" }).OtherAlternatives == 0, "a share link keeps its source");
        Check(ReferenceSwap.Words(offered[2], offered[0], "rent", "the ") == "rental", "a lowered phrase is replaced by a lowered one");
        Check(DocumentIdentity.Of("*Report.docx  -  Word") == DocumentIdentity.Of("Report.docx  -  Word") && DocumentIdentity.Of("(3) Inbox - Mail") == "Inbox - Mail", "a document is the same one with unsaved changes");
        Check(DocumentIdentity.Of("Report.docx - Saved - Word") == "Report.docx - Word", "and while Word saves it");

        var file = Path.Combine(Path.GetTempPath(), $"lasso-references-{Guid.NewGuid():N}.json");
        try
        {
            var store = new ReferenceStore(file);
            store.Add(reference);
            store.Update(reference with { State = ReferenceState.Changed });
            var again = new ReferenceStore(file);
            Check(again.In("winword", "Report").Single() is { State: ReferenceState.Changed, Alternatives.Length: 3 }, "links are kept between launches");
            File.WriteAllText(file, "[{\"Id\":\"x\"},null");
            Check(new ReferenceStore(file).All.Count == 0, "a damaged file is no links, not a crash");
        }
        finally { File.Delete(file); }
    }

    private static void Colours()
    {
        Check(FolderColor.Blue.Hex == "#177DFF" && FolderColor.Parse("#177DFF") == FolderColor.Blue && FolderColor.Parse("blue") == null, "colours are kept as hex");
        Check(FolderColor.Blue.Title == "Blue" && FolderColor.Parse("#010203")!.Value.Title == "#010203", "presets have names");
        Check(FolderColor.Presets.All(preset => { var (h, s, b) = preset.Color.Hsb; return FolderColor.FromHsb(h, s, b) == preset.Color; }), "the palette keeps a colour it opens on");
        Check(FolderColor.Parse("#FFFF00")!.Value.TakesDarkText && !FolderColor.Parse("#1A1A80")!.Value.TakesDarkText, "text on a colour is readable");
    }
}
