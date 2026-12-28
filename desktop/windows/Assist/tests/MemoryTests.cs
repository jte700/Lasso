using Lasso.Windows.Core;
using static Checks;

/// <summary>What the card is focused on. The same cases as desktop/tests/main.swift.</summary>
static class MemoryTests
{
    private static LinkedSource Source(string id, string text, string project = "cad") => new(project, id, "snap-" + id, text);
    private static Dictionary<string, object>? Focus(LinkedSourceMemory memory) =>
        memory.RequestFields().GetValueOrDefault("focusSource") as Dictionary<string, object>;
    private static string? FocusId(LinkedSourceMemory memory) => Focus(memory)?["sourceObjectId"] as string;
    private static (int, int)? FocusWords(LinkedSourceMemory memory) => Focus(memory) is { } focus &&
        focus.TryGetValue("start", out var start) && focus.TryGetValue("end", out var end) ? ((int)start, (int)end) : null;
    private static Dictionary<string, object>[] Pending(LinkedSourceMemory memory) =>
        memory.RequestFields().GetValueOrDefault("pendingDependencies") as Dictionary<string, object>[] ?? [];
    private static string PendingIds(LinkedSourceMemory memory) => string.Join(",", Pending(memory).Select(entry => entry["sourceObjectId"]));
    private static int? Field(LinkedSourceMemory memory, string name) => memory.RequestFields().GetValueOrDefault(name) as int?;
    private static bool Empty(LinkedSourceMemory memory) => memory.RequestFields().Count == 0;
    private static TextAnchor? Words(string text, string typed) => TextAnchor.Make(text, new(text.Length - typed.Length, text.Length));

    private static string Accept(LinkedSourceMemory memory, LinkedSource accepted, string before)
    {
        var text = before + accepted.Text;
        memory.Record(accepted, text, new(before.Length, text.Length));
        return text;
    }

    public static void Run()
    {
        Group("focus and return", FocusAndReturn);
        Group("held lists", HeldLists);
        Group("typed words", TypedWords);
        Group("one level at a time", Levels);
        Group("deleting accepted text", Deleting);
    }

    private static void FocusAndReturn()
    {
        LinkedSource bracket = Source("bracket", "Bracket"), hole = Source("hole", "Bracket Ø8 hole diameter");
        var memory = new LinkedSourceMemory();
        Check(!memory.CanMoveIn(null, null), "with nothing used yet, End has nowhere to go");
        Accept(memory, bracket, "The ");
        memory.Observe("The Bracket beside the Bracket is", true);
        var pending = Pending(memory);
        Check(pending.Length == 1 && (int)pending[0]["start"] == 4 && (int)pending[0]["end"] == 11 &&
            (string)pending[0]["sourceObjectId"] == "bracket" && (string)pending[0]["sourceSnapshotId"] == "snap-bracket",
            "an accepted source is sent where it was inserted, not at a later repeat of its text");
        memory.Observe("The plate is", true);
        Check(Empty(memory), "a source whose text was deleted is not sent");
        var emoji = new LinkedSourceMemory();
        Accept(emoji, bracket, "📐 ");
        emoji.Observe("📐 Bracket is", true);
        Check((int)Pending(emoji)[0]["start"] == 3, "offsets count UTF-16 units");
        memory.Observe("The Bracket is", true);
        Check(Pending(memory).Length == 1 && Focus(memory) == null, "an accepted source is sent for the server to keep");

        memory.MoveOut(bracket);
        Check(Empty(memory), "Home sends no source, so every folder answers the next words");
        Check(memory.CanMoveIn(null, null), "from every folder End can return to the last focus");
        memory.EndMove();
        memory.MoveIn(null, null);
        memory.Observe("The Bracket is shown on the plate. It is", true);
        Check(FocusId(memory) == "bracket" && Pending(memory).Length == 0 && (string)Focus(memory)!["sourceSnapshotId"] == "snap-bracket",
            "with no narrower row, End from every folder returns to the last focus");
        Check(!memory.CanMoveIn(bracket, bracket) && !memory.CanMoveIn(bracket, null), "a focused card goes no further without another row");
        memory.NoteFocus(bracket);
        memory.MoveIn(bracket, hole);
        Check(FocusId(memory) == "hole" && memory.Recent == hole && memory.StepBack == bracket, "End narrows a focused card to the selected row");
        memory.NoteFocus(hole);
        memory.MoveOut(hole);
        Check(FocusId(memory) == "bracket", "Home steps back to the focus the row was chosen on");
        memory.NoteFocus(bracket);
        Check(memory.CanMoveIn(bracket, hole) && memory.StepBack == null, "and Home goes on to every folder");
        memory.MoveIn(bracket, hole);
        Check(FocusId(memory) == "hole", "Home then End returns to the narrowed focus");
    }

    private static void HeldLists()
    {
        LinkedSource invoice = Source("invoice", "Invoice"), bill = Source("bill-1160", "BILL-1160"), bill2 = Source("bill-1190", "BILL-1190");
        var held = new LinkedSourceMemory();
        var invoiceText = Accept(held, invoice, "");
        held.NoteFocus(invoice);
        var billText = Accept(held, bill, invoiceText + " had values, it was ");
        held.Observe(billText + " and ", true);
        held.NoteFocus(invoice);
        Check(held.StepBack == null, "Home from a list a value was tabbed from goes to every folder");
        held.MoveOut(invoice);
        Check(PendingIds(held) == "" && Field(held, "settledValueEnd") == billText.Length && Field(held, "sourceScopeBoundary") == billText.Length,
            "one Home drops the list and the value tabbed from it");
        Check(held.CanMoveIn(null, null) && held.Recent == invoice, "End goes back into the list");

        var mates = new LinkedSourceMemory();
        var first = Accept(mates, bill, Accept(mates, invoice, "") + " was ");
        // The list is noted before the cell is tabbed, as the card shows it in between.
        mates = new LinkedSourceMemory();
        var named = Accept(mates, invoice, "");
        mates.NoteFocus(invoice);
        first = Accept(mates, bill, named + " was ");
        mates.Observe(first + " and ", true);
        mates.NoteFocus(invoice, true);
        Check(mates.StepBack == invoice, "while row mates are shown, Home names the kept column first");
        mates.MoveOut(invoice);
        Check(PendingIds(mates) == "invoice,bill-1160" && Field(mates, "rowScopeBoundary") == first.Length &&
            Field(mates, "settledValueEnd") == null && mates.StepBack == null, "first Home drops the tabbed cell's row mates");
        mates.NoteFocus(invoice);
        Check(Field(mates, "rowScopeBoundary") == first.Length && mates.StepBack == null, "the boundary stays once the list alone comes back");
        mates.MoveOut(invoice);
        Check(PendingIds(mates) == "" && Field(mates, "rowScopeBoundary") == null && Field(mates, "settledValueEnd") == first.Length &&
            Field(mates, "sourceScopeBoundary") == first.Length, "second Home widens to every folder");
        Check(mates.CanMoveIn(null, null) && mates.Recent == invoice, "End can return to the list");
        mates.MoveIn(null, null);
        Check(PendingIds(mates) == "invoice,bill-1160" && Field(mates, "rowScopeBoundary") == first.Length, "End straight after Home returns to the list's own values");

        var next = new LinkedSourceMemory();
        var nextNamed = Accept(next, invoice, "");
        next.NoteFocus(invoice);
        var firstTab = Accept(next, bill, nextNamed + " was ");
        next.Observe(firstTab + " and ", true);
        next.NoteFocus(invoice, true);
        next.MoveOut(invoice);
        next.NoteFocus(invoice);
        var secondTab = Accept(next, bill2, firstTab + " and ");
        next.Observe(secondTab + " for ", true);
        Check(PendingIds(next) == "invoice,bill-1160,bill-1190" && Field(next, "rowScopeBoundary") == firstTab.Length, "a second bill keeps the earlier boundary");
        next.NoteFocus(invoice, true);
        Check(next.StepBack == invoice, "the new bill's row mates step back to the list first");
        next.MoveOut(invoice);
        Check(Field(next, "rowScopeBoundary") == secondTab.Length && next.StepBack == null, "a rapid first Home moves the boundary past the second bill");
        next.MoveOut(invoice);
        Check(PendingIds(next) == "" && Field(next, "settledValueEnd") == secondTab.Length, "a rapid second Home leaves the list");
    }

    private static void TypedWords()
    {
        LinkedSource bracket = Source("bracket", "Bracket"), plate = Source("plate", "Plate");
        const string typed = "Hi Sam, the brac";
        var highlighted = new LinkedSourceMemory();
        highlighted.NoteFocus(bracket);
        Accept(highlighted, plate, "The ");
        highlighted.Observe("The Plate is. " + typed, true);
        Check(highlighted.CanMoveIn(null, bracket), "a highlighted row with values below it comes before the way back");
        var lookup = new LinkedSourceMemory();
        lookup.Observe(typed, true);
        lookup.MoveIn(null, bracket, typed: Words(typed, "brac"));
        Check(FocusId(lookup) == "bracket" && FocusWords(lookup) == (12, 16) && Pending(lookup).Length == 0, "End focuses the row on the words typed to find it");
        lookup.NoteFocus(bracket);
        lookup.Observe(typed + " ho", true);
        Check(FocusWords(lookup) == (12, 16), "words typed after End leave the focus on the typed words");
        Check(!lookup.CanMoveIn(bracket, null) && !lookup.CanMoveIn(bracket, bracket), "a value has nothing below it");
        lookup.MoveOut(bracket);
        Check(Empty(lookup), "Home steps back out to every folder");
        lookup.NoteFocus(null);
        lookup.MoveIn(null, null);
        Check(FocusId(lookup) == "bracket" && FocusWords(lookup) == (12, 16), "Home then End returns to the same focus on the same words");
        lookup.Observe("Hi Sam, the bra", true);
        Check(Empty(lookup), "deleting the typed words ends the focus chosen on them");
        const string retyped = "Hi Sam, the pla";
        lookup.Observe(retyped, true);
        lookup.EndMove();
        lookup.MoveIn(null, plate, typed: Words(retyped, "pla"));
        Check(FocusId(lookup) == "plate" && FocusWords(lookup) == (12, 15), "End on the next words typed opens their row");

        var replaced = new LinkedSourceMemory();
        replaced.Observe("brac", true);
        replaced.MoveIn(null, bracket, typed: Words("brac", "brac"));
        replaced.NoteFocus(bracket);
        Accept(replaced, Source("width", "100 mm"), "");
        Check(FocusId(replaced) == null && PendingIds(replaced) == "width" && replaced.Recent == bracket && replaced.StepBack == bracket,
            "Tab on a value ends the focus End chose, without undoing it");
        replaced.MoveOut(null);
        Check(FocusId(replaced) == "bracket" && FocusWords(replaced) == null, "Home out of that Tab returns to the part");

        var undo = new LinkedSourceMemory();
        const string reven = "Hi Sam, the Reven";
        var revenue = Source("revenue", "Revenue", "finance");
        undo.Observe(reven, true);
        undo.MoveIn(null, revenue, typed: Words(reven, "Reven"));
        undo.NoteFocus(revenue);
        Accept(undo, Source("revenue-value", "485000", "finance"), "Hi Sam, the ");
        Check(FocusId(undo) == null && PendingIds(undo) == "revenue-value", "Tab on the value ends the chosen focus");
        undo.Observe(reven, true);
        Check(FocusId(undo) == "revenue" && FocusWords(undo) == (12, 17), "undoing the Tab returns to the focus on the typed words");

        LinkedSource facilities = Source("facilities", "Facilities", "finance"), budget = Source("facilities-budget", "September Budget CAD", "finance");
        var tabbed = new LinkedSourceMemory();
        var said = Accept(tabbed, facilities, "");
        tabbed.NoteFocus(facilities);
        said = Accept(tabbed, budget, said + " for the ");
        tabbed.Observe(said, true);
        tabbed.NoteFocus(budget);
        tabbed.MoveOut(budget);
        tabbed.NoteFocus(facilities);
        Check(tabbed.SteppedOutOf == budget && !tabbed.CanMoveIn(facilities, null) && tabbed.CanMoveIn(facilities, null, budget),
            "the row Home stepped out of can be gone back into");
        Check(tabbed.MoveIn(facilities, null, budget) == budget && PendingIds(tabbed) == "facilities,facilities-budget" && tabbed.SteppedOutOf == null,
            "End then undoes Home");

        LinkedSource column = Source("invoice-date", "Invoice date", "accounts"), payables = Source("payables", "Accounts-Payable.csv", "accounts");
        var history = new LinkedSourceMemory();
        Accept(history, payables, "See ");
        history.NoteFocus(payables);
        history.MoveIn(payables, column);
        history.NoteFocus(column);
        history.MoveOut(column);
        history.NoteFocus(payables);
        history.MoveOut(payables);
        history.NoteFocus(null);
        Check(history.MoveIn(null, null) == payables && history.SteppedOutOf == column, "two Homes are undone by two Ends, the first into the file");
        history.NoteFocus(payables);
        history.MoveIn(payables, null, column);
        Check(FocusId(history) == "invoice-date", "the second goes back into the column");

        var leaf = new LinkedSourceMemory();
        Accept(leaf, Source("width", "100 mm"), "It is ");
        leaf.NoteFocus(null);
        Check(leaf.Recent == null && !leaf.CanMoveIn(null, null), "a value tabbed from every folder is no way back for End");

        var moving = new LinkedSourceMemory();
        Accept(moving, bracket, "The ");
        moving.Observe("The Bracket is", true);
        Check(!moving.KeepsEmptyCard(bracket), "an empty answer to typing closes the card");
        moving.MoveOut(bracket);
        Check(moving.KeepsEmptyCard(null), "after Home an empty card stays");
        moving.EndMove();
        Check(!moving.KeepsEmptyCard(null), "typing on closes an empty card again");
        moving.MoveIn(null, null);
        Check(moving.KeepsEmptyCard(bracket), "after End an empty card stays");
        var fresh = new LinkedSourceMemory();
        fresh.MoveOut(null);
        Check(!fresh.KeepsEmptyCard(null), "with nowhere to move back, an empty card closes");
    }

    private static void Levels()
    {
        LinkedSource bracket = Source("bracket", "Bracket"), width = Source("width", "Bracket overall X extent");
        var memory = new LinkedSourceMemory();
        memory.NoteFocus(null);
        memory.Observe(Accept(memory, bracket, "the "), true);
        memory.NoteFocus(bracket);
        Check(memory.StepBack == null, "the card Tab focused steps back to every folder");
        memory.MoveIn(bracket, width);
        memory.NoteFocus(width);
        Check(FocusId(memory) == "width" && memory.StepBack == bracket, "End narrows to the measurement");
        memory.MoveOut(width);
        Check(FocusId(memory) == null && PendingIds(memory) == "bracket", "Home asks for the part's values again");
        memory.NoteFocus(bracket);
        Check(memory.CanMoveIn(bracket, width), "End can narrow again");
        memory.MoveOut(bracket);
        Check(Empty(memory), "a second Home reaches every folder");
        memory.NoteFocus(null);
        Check(memory.Recent == bracket && memory.KeepsEmptyCard(null), "End returns to the part");
        memory.MoveIn(null, null);
        memory.NoteFocus(bracket);
        memory.MoveIn(bracket, width);
        memory.NoteFocus(width);
        memory.MoveOut(width);
        Check(FocusId(memory) == null && PendingIds(memory) == "bracket", "each End is undone by one Home");
        memory.NoteFocus(bracket);
        memory.MoveOut(bracket);
        Check(Empty(memory) && memory.StepBack == null, "and the last one returns to every folder");

        LinkedSource file = Source("payables", "Accounts-Payable", "accounts"), column = Source("invoice-date", "Invoice Date", "accounts");
        var chain = new LinkedSourceMemory();
        var sentence = Accept(chain, file, "");
        chain.Observe(sentence + " inv", true);
        chain.NoteFocus(null);
        sentence = Accept(chain, column, sentence + " ");
        chain.Observe(sentence + " ", true);
        chain.NoteFocus(column);
        Check(chain.StepBack == null, "a source tabbed from every folder steps back to it");
        chain.MoveOut(column);
        Check(PendingIds(chain) == "payables", "Home on a tabbed column steps back to its file");
        chain.Observe(sentence[..^1], true);
        Check(PendingIds(chain) == "payables", "deleting the column afterwards changes nothing more");

        LinkedSource row = Source("city-row", "City Office Consumables", "accounts"), cell = Source("city-amount", "City Office Consumables · Amount", "accounts");
        var nested = new LinkedSourceMemory();
        Accept(nested, column, "");
        nested.NoteFocus(column);
        nested.MoveIn(column, row);
        nested.NoteFocus(row);
        nested.MoveIn(row, cell);
        nested.NoteFocus(cell);
        Check(nested.StepBack == row, "a row narrowed twice steps back to the row first");
        nested.MoveOut(cell);
        Check(FocusId(nested) == "city-row", "then to the row");
        nested.NoteFocus(row);
        Check(nested.StepBack == column, "and names the column next");
        nested.MoveOut(row);
        Check(FocusId(nested) == null && PendingIds(nested) == "invoice-date", "then to the column accepted with Tab");

        var header = Source("header-row", "Vendor", "accounts");
        var replacing = new LinkedSourceMemory();
        var written = Accept(replacing, column, "");
        replacing.NoteFocus(column);
        replacing.MoveIn(column, row);
        replacing.NoteFocus(row);
        written = Accept(replacing, header, written + " ");
        replacing.Observe(written + " ", true);
        replacing.NoteFocus(header);
        Check(replacing.StepBack == row, "a source tabbed on a narrowed card names that focus");
        replacing.MoveOut(header);
        Check(FocusId(replacing) == "city-row", "and Home goes there");

        var deleted = new LinkedSourceMemory();
        var value = Accept(deleted, bracket, "the ");
        deleted.NoteFocus(bracket);
        value = Accept(deleted, Source("x-extent-value", "100 mm"), value + " is ");
        deleted.NoteFocus(null);
        deleted.Observe(value[..^2], true);
        deleted.NoteFocus(bracket);
        Check(PendingIds(deleted) == "bracket", "deleting the value shows the part's list again");
        deleted.MoveIn(bracket, width);
        Check(FocusId(deleted) == "width", "End then narrows it");
        deleted.NoteFocus(width);
        deleted.MoveOut(width);
        deleted.NoteFocus(bracket);
        deleted.MoveOut(bracket);
        Check(Empty(deleted), "and Home steps back to every folder");

        var removing = new LinkedSourceMemory();
        var quote = Source("quote", "Quote 114", "finance");
        Accept(removing, quote, Accept(removing, bracket, "the ") + " and ");
        removing.MoveOut(quote);
        removing.Keep(["cad"]);
        Check(PendingIds(removing) == "bracket", "a removed folder takes the Home out of its source along");
        Check(CardHighlight.Landing("width", ["height", null, "width"]) == 2, "Home opens on the row it stepped out of");
        Check(CardHighlight.Landing("gone", ["height", null]) == 0 && CardHighlight.Landing(null, ["height"]) == 0, "any other list opens at the top");
    }

    private static void Deleting()
    {
        LinkedSource file = Source("payables", "Accounts-Payable.csv", "accounts"), column = Source("invoice-date", "Invoice Date", "accounts"),
            date = Source("city-date", "2026-09-30", "accounts"), row = Source("city-row", "City Office Consumables", "accounts");
        var memory = new LinkedSourceMemory();
        var text = Accept(memory, date, Accept(memory, column, Accept(memory, file, "") + " ") + " is ");
        memory.Observe(text, true);
        Check(PendingIds(memory) == "payables,invoice-date,city-date", "each accepted source is sent");
        memory.Observe(text[..^1], true);
        Check(PendingIds(memory) == "payables,invoice-date", "deleting into the last value steps back to the column");
        memory.Observe("Accounts-Payable.csv Invoice Da", true);
        Check(PendingIds(memory) == "payables", "deleting the column steps back to the file");
        memory.Observe("Accounts-Payable.cs", true);
        Check(Empty(memory) && !memory.CanMoveIn(null, null), "deleting the first text returns to every folder");
        memory.Observe(text, true);
        Check(PendingIds(memory) == "payables,invoice-date,city-date", "text that comes back is focused again");

        var narrowed = new LinkedSourceMemory();
        var sentence = Accept(narrowed, file, "");
        narrowed.Observe(sentence + " ", true);
        narrowed.MoveIn(file, row);
        sentence = Accept(narrowed, date, sentence + " shows ");
        narrowed.Observe(sentence, true);
        Check(FocusId(narrowed) == null && PendingIds(narrowed) == "payables,city-date", "Tab ends the focus chosen with End");
        narrowed.Observe("Accounts-Payable.csv shows 2026-", true);
        Check(FocusId(narrowed) == "city-row", "deleting the last value returns to the row End had chosen");
        narrowed.Observe("Accounts-Payable", true);
        Check(Empty(narrowed), "deleting the file it was chosen on returns to every folder");

        var returned = new LinkedSourceMemory();
        returned.Observe(Accept(returned, file, "See ") + " for", true);
        returned.MoveOut(file);
        returned.MoveIn(null, null);
        Check(PendingIds(returned) == "payables", "Home then End focuses the file again");
        returned.Observe("See ", true);
        Check(Empty(returned) && !returned.CanMoveIn(null, null), "deleting the file's name ends that focus and the way back to it");

        var scrolled = new LinkedSourceMemory();
        Accept(scrolled, file, "In ");
        scrolled.Observe("In Accounts-Payable.csv the", true);
        scrolled.MoveIn(file, row);
        scrolled.Observe(" supplier was paid late, and the next words are all that the window still holds", false);
        Check(FocusId(scrolled) == "city-row", "accepted text scrolled out of the window is not deleted");
        scrolled.Observe("In the", true);
        Check(Empty(scrolled), "a window from the start of the field without it is a deletion");
    }
}
