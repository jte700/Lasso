using Lasso.Windows.Core;
using static Checks;

/// <summary>Text rules around typing and inserting. The same cases as desktop/tests/main.swift.</summary>
static class TypingTests
{
    public static void Run()
    {
        Group("anchors", Anchors);
        Group("transaction", Transaction);
        Group("undo", Undo);
        Group("casing", Casing);
        Group("typed ahead", Ahead);
        Group("shadow text", Shadow);
        Group("escape", Escape);
        Group("words", Words);
        Group("spoken tab", Spoken);
    }

    private static TextRange? Find(TextAnchor anchor, string text) =>
        TextAnchorResolver.Resolve(anchor, text) is { IsResolved: true } found ? found.Range : null;

    private static void Anchors()
    {
        const string saw = "I saw revenue.";
        var anchor = TextAnchor.Make(saw, new(6, 13))!;
        Check(Find(anchor, saw) == new TextRange(6, 13), "an accepted word is found by its context");
        Check(Find(anchor, "Earlier revenue. I saw revenue.")?.Start == 23, "an earlier occurrence cannot take the link");
        Check(TextAnchorResolver.Resolve(anchor, "I saw profits.").Failure == AnchorFailure.TextMissing, "edited text loses the link");
        var far = TextAnchor.Make("total", new(0, 5), 5000)!;
        Check(TextAnchorResolver.Resolve(far, "a total b total c").Failure == AnchorFailure.Ambiguous, "repeats nothing tells apart are never guessed");
        Check(TextAnchor.Make("abc", new(2, 5)) == null && TextAnchor.Make("abc", new(1, 1)) == null, "a range outside the text makes no anchor");
        Check(Find(TextAnchor.Make("Revenue", new(0, 7))!, "Revenue grew")?.Start == 0, "typing after a word keeps its link");
    }

    private static void Transaction()
    {
        const string sentence = "The expected cost of office sup";
        var plan = CompletionTransaction.Plan(sentence, "Office Supplies")!;
        Check(plan.Range.Length == 10 && plan.ExpectedPrefix == "office sup", "rewrites only \"office sup\", never the sentence");
        Check(Apply(plan, sentence) == "The expected cost of Office Supplies", "the sentence survives");
        Check(CompletionTransaction.Validate(plan, "The expected cost of office supper dish") == CompletionFailure.PrefixMismatch, "refuses text that has moved on");
        Check(CompletionTransaction.Validate(plan, "short") == CompletionFailure.RangeOutOfBounds, "refuses a range outside the document");
        var lower = CompletionTransaction.Plan(sentence, "office supplies")!;
        Check(CompletionTransaction.Verify(new(0, sentence), new(0, Apply(lower, sentence)), lower).Verified?.DocumentRange == new TextRange(21, 36), "accepts a clean edit");
        Check(CompletionTransaction.Verify(new(0, sentence), new(0, "expected cost of office supplies"), lower).Failure == CompletionFailure.OutsideRangeModified, "rejects an edit that changed other text");
        Check(CompletionTransaction.Verify(new(0, sentence), new(0, sentence), lower).Failure != CompletionFailure.None, "rejects an edit that never happened");

        var full = new string('x', 1300) + sentence;
        var start = full.Length - 1200;
        var window = full[start..];
        var moved = CompletionTransaction.Plan(window, "office supplies")!;
        var after = full[..(start + moved.Range.Start)] + moved.InsertText;
        var verified = CompletionTransaction.Verify(new(start, window), new(after.Length - 1200, after[^1200..]), moved).Verified;
        Check(verified?.DocumentRange == new TextRange(start + moved.Range.Start, after.Length) &&
            after[^1200..][verified!.SnapshotRange.Start..verified.SnapshotRange.End] == "office supplies", "verifies after the 1,200-character window shifts");

        const string spaced = "The supplies increased by\u00A0";
        var value = CompletionTransaction.Plan(spaced, "400")!;
        Check(CompletionTransaction.Verify(new(0, spaced), new(0, "The supplies increased by 400"), value).Failure == CompletionFailure.None, "accepts a no-break space turning into a space");
        Check(CompletionTransaction.Verify(new(0, spaced), new(0, "The supplies increased on 400"), value).Failure == CompletionFailure.OutsideRangeModified, "but not a changed word");

        var claimed = CompletionReplacement.Capture(6, 13, "I saw revenue", "revenue")!;
        Check(Accept("I saw revenue", "Sales revenue", claimed) == "I saw Sales revenue", "replaces exactly the claimed word");
        Check(CompletionReplacement.Capture(6, 12, "I saw revenue") == null, "a claim that stops inside a word is refused");
        Check(CompletionReplacement.Capture(6, 13, "I saw revenue  ")?.PreservedSuffix == "  ", "spaces typed after the claim are kept");
        Check(CompletionReplacement.Capture(1, 2, "😀") == null, "a claim inside an emoji is refused");
        Check(CompletionReplacement.TerminalNumber("The budget is $1,20 ")?.TypedText == "$1,20" && CompletionReplacement.TerminalNumber("In 2026 we") == null, "a number being typed is replaced whole");
        Check(CompletionReplacement.TypedSpelling(4, 7, "The net", "Net income")?.TypedText == "net" && CompletionReplacement.TypedSpelling(4, 7, "The net", "Gross") == null, "words that spell the insertion are written over");
        Check(Accept("The bracket is", "100 mm", new(14, ""), true) == "The bracket is 100 mm" && Accept("(", "100 mm", new(1, ""), true) == "(100 mm", "a value is spaced from the words before it");
        Check(!CompletionTransaction.IsWellFormed("\ud800") && CompletionTransaction.IsWellFormed("🌱 ok"), "malformed text is never typed");
    }

    private static void Undo()
    {
        const string after = "The plate is Bracket.step";
        var insertion = new AcceptedInsertion("editor", 100 + after.Length, "Bracket.step", "bra");
        var plan = insertion.RevertPlan(new(100, after))!;
        Check(Apply(plan, after) == "The plate is bra" && CompletionTransaction.Validate(plan, after) == CompletionFailure.None, "undo puts back the typed word");
        Check(insertion.RevertPlan(new(100, after + "x")) == null && insertion.RevertPlan(new(100, after[..^3])) == null &&
            insertion.RevertPlan(new(99, "The plate is Bracket.stp ")) == null, "after more typing the host's own undo applies");
        Check(Apply(insertion.UnlinkPlan(new(100, after))!, after) == after, "unlinking keeps the words");
        const string nbsp = "The hole is 8 mm\u00A0";
        Check(new AcceptedInsertion("editor", nbsp.Length, "8 mm ", "").RevertPlan(new(0, nbsp))?.ExpectedPrefix == "8 mm\u00A0", "a no-break space is still the insertion's space");
    }

    private static void Casing()
    {
        void Cased(string label, string typed, string before, string expected) =>
            Check(InsertionCasing.Match(label, typed, before) == expected, $"\"{label}\" for \"{typed}\" after \"{before}\" is \"{expected}\", not \"{InsertionCasing.Match(label, typed, before)}\"");
        Cased("Office Supplies", "office sup", "We spent on ", "office supplies");
        Cased("Office Supplies", "office sup", "Done. ", "Office Supplies");
        Cased("Office Supplies", "Office sup", "We spent on ", "Office Supplies");
        Cased("OPERATING EXPENSES", "operating expenses", "The other ", "operating expenses");
        Cased("NET INCOME", "net inc", "Our ", "net income");
        Cased("REVENUES", "revenues", "Total ", "revenues");
        Cased("OPERATING EXPENSES", "operating expenses", "", "Operating Expenses");
        Cased("OPERATING EXPENSES", "Operating expenses", "Costs rose. ", "Operating Expenses");
        Cased("INTEREST (INCOME), EXPENSE & TAXES", "interest", "", "Interest (Income), Expense & Taxes");
        Cased("OPERATING EXPENSES", "OPERATING", "The other ", "OPERATING EXPENSES");
        Cased("NASA", "nasa", "Ask ", "NASA");
        Cased("US GAAP", "us gaap", "Under ", "US GAAP");
        Cased("EBITDA", "ebitda", "The ", "EBITDA");
        Cased("Q3 REVENUE 2026", "q3 rev", "The ", "Q3 revenue 2026");
        Cased("THE SYSTEM SHALL COMPLY", "", "It says ", "THE SYSTEM SHALL COMPLY");
        Cased("invoice", "Inv", "", "Invoice");
        Cased("due date", "Due", "", "Due date");
        Cased("o'clock", "O'c", "", "O'clock");
        Cased("iPhone", "Iph", "", "iPhone");
        Cased("pH", "Ph", "", "pH");
        Cased("invoice.pdf", "Inv", "", "invoice.pdf");
        Cased("v2", "V2", "", "v2");
        Cased("invoice", "inv", "The ", "invoice");
    }

    private static void Ahead()
    {
        const string answered = "The quarter's rev";
        var start = "The quarter's ".Length;
        var word = CompletionReplacement.Capture(start, answered.Length, answered)!;
        Check(TypedAhead.TypedOn(answered, answered + "en") == "en" && TypedAhead.TypedOn(answered, answered) == null &&
            TypedAhead.TypedOn(answered, "The quarter's re") == null && TypedAhead.TypedOn(answered, "The quarter's cost") == null &&
            TypedAhead.TypedOn(answered, answered + "\nNext") == null, "only letters added at the caret are typing on");
        var carried = TypedAhead.Carry(word, "Revenue", "en");
        Check(carried?.Start == start && carried.ExpectedText == "reven", "Revenue still spells rev typed on to reven");
        Check(Accept(answered + "en", "Revenue", carried) == "The quarter's Revenue", "Tab writes over every letter typed");
        Check(TypedAhead.Carry(word, "Revenue", "ue") == null && TypedAhead.Carry(null, "Revenue", "e") == null, "a row the letters no longer spell leaves the list");
        var spaced = TypedAhead.Carry(CompletionReplacement.Capture(0, 6, "office"), "Office Supplies", " ");
        Check(spaced?.TypedText == "office" && spaced.PreservedSuffix == " " && TypedAhead.Carry(spaced, "Office Supplies", "su")?.TypedText == "office su", "a name of several words follows the next word begun");
        var caret = new CompletionReplacement(answered.Length, "");
        Check(TypedAhead.Carry(caret, " was 485,000", " wa")?.ExpectedText == " wa" && TypedAhead.Carry(caret, "485,000", "4")?.TypedText == "4" &&
            TypedAhead.Carry(caret, "485,000", "5") == null && TypedAhead.Carry(caret, "485,000", " ") == null, "a value begun at the caret is written over by the value");
    }

    private static void Shadow()
    {
        const KeyModifiers none = KeyModifiers.None;
        Check(ShadowText.For(0x41, none, "a")?.Insert == "a" && ShadowText.For(0x41, KeyModifiers.Shift, "A")?.Insert == "A" && ShadowText.For(0x20, none, " ")?.Insert == " ", "letters and spaces are typed at the caret");
        Check(ShadowText.For(KeyCodes.Back, none, "\b")?.DeletesBackward == true, "Backspace takes the character before the caret");
        Check(ShadowText.For(0x41, KeyModifiers.Control, "a") == null && ShadowText.For(0x41, KeyModifiers.Alt, "å") == null && ShadowText.For(0x20, none, "") == null &&
            ShadowText.For(KeyCodes.Return, none, "\r") == null && ShadowText.For(KeyCodes.Back, KeyModifiers.Control, "\b") == null && ShadowText.For(0x41, none, null) == null, "a shortcut, a dead key or Enter is not known");
        Check(ShadowText.Apply(new("e"), "Rev") == "Reve" && ShadowText.Apply(new("😀"), "Hi") == "Hi😀" && ShadowText.Apply(new(null), "Hi") == "H", "edits happen at the caret");
        Check(ShadowText.Apply(new(null), "") == null && ShadowText.Apply(new(null), "Hi😀") == null, "Backspace over an emoji is left to the field's read");
    }

    private static void Escape()
    {
        var quiet = new EscapeQuiet();
        quiet.Escaped("The other rev");
        Check(quiet.Holds("The other reven") && quiet.Holds("The other re") && quiet.Holds("The other revenue "), "the card stays closed for the word it was closed on");
        Check(!quiet.Holds("The other revenue w") && !quiet.IsHolding, "the next word brings it back");
        quiet.Escaped("The other ");
        Check(quiet.Holds("The other  ") && !quiet.Holds("The other r"), "after a space the next word begun brings it back");
        quiet.Escaped("Done. The rev", true);
        Check(quiet.Holds("Done. The rev is up") && !quiet.Holds("Done. The rev is up. N"), "through the sentence, the next sentence brings it back");
        quiet.Escaped("abc");
        Check(!quiet.Holds("xyz"), "another field's text ends the hold");
    }

    private static void Words()
    {
        const string line = " 6061 aluminium with a 3 mm wall, anodised black.";
        Check(!WordChoice.Offers("Office supplies budget") && !WordChoice.Offers("first line\nsecond line here"), "names and several lines do not open into words");
        Check(!WordChoice.Offers(line, "/Decks/Overview.PPTX") && WordChoice.Offers(line, "/Notes/Close.md") && WordChoice.Offers("const total = await fetchTotal(id);"), "sentences and code do, never a slide's");
        var words = WordChoice.Open(line)!;
        Check(words.Words.Count == 9 && words.IsWhole && words.ChosenText == line && !words.StartsMidLine, "the line opens whole");
        var fewer = words.Move(false, true).Move(false, true);
        Check(fewer.ChosenText == " 6061 aluminium with a 3 mm wall" && fewer.Move(true, true).ChosenText == " 6061 aluminium with a 3 mm wall, anodised", "Shift+Left takes words off the end, and the comma before them");
        var start = WordChoice.Open(line, true)!.Move(true, true).Move(true, true);
        Check(start.ChosenText == "with a 3 mm wall, anodised black." && start.StartsMidLine, "opened from the start, Shift+Right takes words off the start");
        var middle = words.Move(false, false);
        Check(middle.Selection.IsEmpty && middle.Caret == 0 && middle.ChosenText == null, "Left collapses the selection");
        middle = middle.Move(true, false).Move(true, false);
        for (var i = 0; i < 5; i++) middle = middle.Move(true, true);
        Check(middle.ChosenText == "with a 3 mm wall", "words from the middle are moved to, then selected");
        middle = middle.Move(false, true, true);
        Check(middle.ChosenText == " 6061 aluminium" && middle.Move(true, true, true).ChosenText == "with a 3 mm wall, anodised black.", "selecting to either end keeps the anchor");
        Check(words.Select(6, 3).ChosenText == "a 3 mm wall" && words.Select(4, 4).ChosenText == "3", "dragging selects words either way");
        Check(WordChoice.Open("if (total > limit) { return limit; }")!.Select(0, 3).ChosenText == "if (total > limit)", "code is chosen by its spaces");
    }

    private static void Spoken()
    {
        const string card = "I need the brac";
        int? Said(string current) => SpokenAccept.SpokenLength(card, current);
        Check(Said(card + " tab") == 4 && Said(card + " Tab.") == 5 && Said(card + ". Tab.") == 6 && Said(card + " tab, ") == 6 && Said(card + " TAB!") == 5, "the word tab after the card's text is the command");
        Check(Said(card + " tab key") == 8 && Said(card + "\t") == 1 && Said(card + " \t") == 2 && SpokenAccept.SpokenLength(card + " ", card + " tab") == 3, "so are tab key and a tab character");
        foreach (var other in new[] { " tablet", " table", " stab", " tab tab", " new tab", "tab", "\ntab", " tab\n", "\t\t", "", "              tab" })
            Check(Said(card + other) == null, $"\"{other}\" is text");
        Check(Said("I need thy brac tab") == null && Said("the brac tab") == null, "revised words, or a field without the card's, make the card out of date");
        var plan = CompletionTransaction.Plan(card, "Bracket", CompletionReplacement.Capture(11, card.Length, card, "brac"))!;
        foreach (var current in new[] { card + " Tab.", card + "\t" })
            Check(Apply(SpokenAccept.Plan(plan, card, current, Said(current)!.Value)!, current) == "I need the Bracket", "one edit takes the word back out and inserts");
        Check(SpokenAccept.Plan(plan, card, "I need the brak tab", 4) == null, "the edit refuses a changed fragment");
        Check(SpokenAccept.PauseMarkLength("Other revenue.") == 1 && SpokenAccept.PauseMarkLength("We spent on supplies, ") == 2 && SpokenAccept.PauseMarkLength("Wait...") == 0 &&
            SpokenAccept.PauseMarkLength("See (Revenue).") == 0 && SpokenAccept.PauseMarkLength("Total:\n") == 0 && SpokenAccept.PauseMarkLength(".") == 0, "one mark straight after a word is dictation's pause");
        const string was = "Other revenue was";
        var value = CompletionTransaction.Plan(was, "400", new(was.Length, ""), true)!;
        Check(Apply(SpokenAccept.Plan(value, was, was + ". ", 2, ". ")!, was + ". ") == "Other revenue was 400. ", "a value goes before the mark, not after it");
    }
}
