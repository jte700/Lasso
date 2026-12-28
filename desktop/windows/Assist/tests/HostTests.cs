using System.Text.Json;
using Lasso.Windows.Core;
using static Checks;
using static LoopTests;

/// <summary>Sharing, folders, provenance and the document check. The cases follow desktop/tests/main.swift.</summary>
static class HostTests
{
    public static void Run()
    {
        Group("what is shared", Sharing);
        Group("marking up pages", Markup);
        Group("work directories", Directories);
        Group("AI's marks", Marks);
        Group("writer prompts", Prompts);
        Group("tips and lines", Lines);
        Group("Check a Document", DocumentCheck);
        Group("opening a source", Opening);
    }

    private static void Sharing()
    {
        Check(ShareScopes.Offered("a.mp4", true) is [ShareScope.Document], "a video is shared whole");
        Check(ShareScopes.Offered("Deck.pptx", true).SequenceEqual([ShareScope.Document, ShareScope.Indexed, ShareScope.Marked]) && ShareScopes.Offered("Deck.pptx", false).SequenceEqual([ShareScope.Document, ShareScope.Marked]), "a deck offers its cited slide only when one is cited");
        Check(ShareScopes.Offered("Lease.pdf", true).SequenceEqual([ShareScope.Document, ShareScope.Redacted, ShareScope.Marked]), "a PDF has no cited part, and can be redacted or marked");
        Check(ShareScopes.Default("Budget.xlsx") == ShareScope.Indexed && ShareScopes.Default("Lease.docx") == ShareScope.Document && ShareScopes.Default("Site.png") == ShareScope.Document, "a table starts on the cited part, writing and pictures on the whole");
        var area = ShareMask.Area("PDF", true, 0.9, 0.8, 1.4, -0.2, 3)!;
        Check(area is { Page: 3, X: 0.9, Y: 0 } && area.X + area.Width <= 1 && area.Height > 0.79, "an area dragged off its page stops at the edge");
        Check(ShareMask.Area("IMAGE", true, 0.5, 0.5, 0.5, 0.9) == null && ShareMask.Area("IMAGE", true, 1.2, 0, 1.5, 1) == null, "an area with no width is nothing");
        Check(area.Contains(0.95, 0.1) && !area.Contains(0.5, 0.1), "a point is inside its area only");
        for (var left = 0.01; left < 1; left += 0.0137) if (ShareMask.Area("PDF", false, left, 0, 1, 1) is { } each) Check(each.X + each.Width <= 1, "no area passes its page by a rounding");
        Check(JsonSerializer.Serialize(new ShareMask("CELL", true) { Sheet = 1, Row = 2, Column = 3 }.Payload) == """{"kind":"CELL","effect":"BLANK","sheet":1,"row":2,"column":3}""", "a covered cell is sent as the server reads it");

        var none = new Dictionary<string, ShareMask>();
        var cell = new ShareMask("CELL", false) { Row = 2, Column = 2 };
        var covered = new MaskDrag(cell, none).Through(3, 1);
        Check(covered.Count == 4 && covered.ContainsKey("cell:0:3:1"), "a drag covers every cell between its ends");
        Check(new MaskDrag(cell, covered).Through(2, 2).Count == 3, "a drag begun on a covered cell uncovers");
        var history = new EditHistory<string>("a");
        history.Change("b");
        history.Preview("c");
        history.Change("d", "b");
        Check(history.Undo() && history.Current == "b" && history.Undo() && history.Current == "a" && !history.Undo() && history.Redo() && history.Redo() && history.Current == "d", "a drag's previews are one edit to undo");
        history.Undo();
        history.Change("e");
        Check(!history.CanRedo, "a new edit ends what could be redone");

        Check(KeyWarning.Text([new(4, "API key")]) == "Line 4 looks like it holds an API key.", "one key is named with its line");
        Check(KeyWarning.Text([new(1, "password"), new(2, "password")]) == "Lines 1 and 2 look like they hold passwords.", "two of a kind are named together");
        Check(KeyWarning.Text([new(1, "password"), new(2, "API key"), new(5, "token"), new(9, "token")]) == "Lines 1, 2, 5 and 1 more look like they hold keys or passwords.", "many are counted");
        var code = ShareDocument.Parse(Parse("""{"document":{"kind":"TEXT","layout":"code","blocks":["a","KEY=1"]},"keyLines":[{"line":2,"kind":"API key"}]}"""));
        Check(KeyWarning.For(code, ShareScope.Document, [])!.EndsWith("Choose Select & redact to cover it.", StringComparison.Ordinal) && KeyWarning.For(code, ShareScope.Indexed, []) == null, "the whole file warns, its cited part does not");
        Check(KeyWarning.For(code, ShareScope.Redacted, [new("BLOCK", true) { Block = 1 }]) == null && KeyWarning.For(code, ShareScope.Redacted, [])!.EndsWith("Click it to cover it.", StringComparison.Ordinal), "covering the line ends the warning");
    }

    private static void Markup()
    {
        PageWord[] words = [new("The", 0.1, 0.1, 0.05, 0.02), new("de-", 0.2, 0.101, 0.05, 0.02), new("sign", 0.1, 0.14, 0.05, 0.02), new("load", 0.2, 0.14, 0.05, 0.02)];
        Check(PageWords.Find(words, "design load") is (1, 3), "a passage broken over two lines is found by its letters");
        Check(PageWords.Find(words, "live load") == null && PageWords.Find(words, "a") == null, "words that are not there, or too few, are not found");
        Check(PageWords.Nearest(words, 0.9, 0.15) == 3 && PageWords.Nearest(words, 0, 0) == 0, "a drag reaches the closest word of the closest line");
        Check(PageWords.Bars(words) is [{ Text: "The de-" }, { Text: "sign load" }], "a run of words is one bar to a line");
        foreach (var turn in new[] { 0, 90, 180, 270 }) { var (x, y) = PageTurn.ToFile(0.2, 0.7, turn); var back = PageTurn.ToShown(x, y, turn); Check(Math.Abs(back.X - 0.2) < 1e-9 && Math.Abs(back.Y - 0.7) < 1e-9, $"a point on a page turned {turn} comes back to itself"); }
        Check(PageTurn.ToFile(0, 0, 90) is (0, 1), "the top left of a page turned right is the file's bottom left");

        var session = new MarkupSession();
        void Draw(double from, double to) { session.Begin(1, from, 0.5, 1.3, 0.01); session.Move(1, to, 0.5, 1.3, 0.01); session.End(); }
        Draw(0.1, 0.3);
        Draw(0.6, 0.8);
        Check(session.Marks.Count == 2 && session.Marks[0].Points.Count == 2, "each stroke is one mark");
        session.Begin(1, 0.1, 0.1, 1.3, 0);
        session.Move(1, 0.1001, 0.1, 1.3, 0);
        session.Move(2, 0.5, 0.1, 1.3, 0);
        session.End();
        Check(session.Marks[2].Points.Count == 1, "a stroke skips points closer than it can show, and stays on its page");
        session.Undo();
        session.Hand = null;
        session.Begin(1, 0.2, 0.505, 1.3, 0.01);
        session.Move(1, 0.7, 0.5, 1.3, 0.01);
        session.End();
        Check(session.Marks.Count == 0 && session.Undo() && session.Marks.Count == 2, "one drag of the eraser is one step to undo");
        session.Choose("#28A745");
        Check(session.Hand == MarkTool.Pen && session.Color == "#28A745", "choosing a colour puts the pen back in hand");
        Check(WordSteps.Next("the main  span", 3) == 8 && WordSteps.Previous("the main  span", 10) == 4 && WordSteps.Around("don’t stop", 2) == new TextRange(0, 5), "word steps cross spaces and keep an apostrophe");
    }

    private static void Directories()
    {
        static WorkDirectory Folder(string json) => WorkDirectory.Parse(Parse(json))!;
        var one = Folder("""{"id":"a","rootPath":"C:\\Work\\Bridge\\","active":true,"fileCount":3}""");
        Check(one is { Name: "Bridge", Suggests: true, NeedsAttention: false }, "a folder is named by the end of its path");
        Check(Folder("""{"id":"a","rootPath":"C:\\W","active":true,"error":"x","issue":{"message":"Locked","fix":{"label":"Try Again"}}}""") is { NeedsAttention: true, Suggests: false, Issue: { Message: "Locked", Fix: "Try Again" } }, "a folder in trouble says what fixes it");
        Check(WorkspaceText.DistinctNames([("Docs", "C:\\A\\Docs"), ("Docs", "D:\\Docs"), ("Work", "C:\\Work")]).SequenceEqual(["C:\\A\\Docs", "D:\\Docs", "Work"]), "two folders of one name are told apart by path");
        (string Id, bool On)[] rows = [("a", false), ("b", true), ("c", true)];
        Check(string.Concat(WorkspaceText.Listed(rows, row => row.On, row => row.Id, null).Select(row => row.Id)) == "bca", "folders switched on come first");
        Check(string.Concat(WorkspaceText.Listed(rows, row => row.On, row => row.Id, ["a", "b"]).Select(row => row.Id)) == "abc", "an open panel's rows hold their places, new ones last");
        string[] order = ["a", "b", "c", "d"];
        var picked = FolderSelection.None.Toggling("b", order, false).Toggling("d", order, true);
        Check(picked.Ordered(order).SequenceEqual(["b", "c", "d"]) && picked.Pruned(["a", "b"]) is { Ids.Count: 1, Anchor: null }, "Shift chooses a run, and folders that went are let go");
        Check(WorkspaceText.RemovalQuestion(["A", "B", "C", "D", "E", "F", "G"]).Details.StartsWith("A, B, C, D, E and 2 more will", StringComparison.Ordinal) && WorkspaceText.RemovalQuestion(["A"]).Message == "Remove “A” from Lasso?", "removing names the first five");
        var adding = new FolderAddition(["C:\\Work\\Bridge"]);
        Check(adding.State([]) == ("Adding Bridge", "Waiting to start", null, false), "a folder being added waits to start");
        Check(adding.State([Folder("""{"id":"a","rootPath":"c:/work/bridge","active":true,"indexing":{"percent":40,"phase":"reading"}}""")]) == ("Adding bridge", "Reading files", 40, false), "then says how far it is, whatever the path's case");
        Check((adding with { Succeeded = true }).State([one]) == ("Bridge is ready", "3 files", null, false) && (adding with { Succeeded = false }).State([]).Failed, "and how it ended");
        var drive = ExternalDrive.Parse(Parse("""{"id":"d","name":"T7","rootPath":"E:\\","connected":true,"projects":[{"name":"Site"}]}"""))!;
        Check(drive.RelativePaths(["E:\\", "e:\\Photos\\2026"])!.SequenceEqual([".", "Photos/2026"]) && drive.RelativePaths(["C:\\x"]) == null, "folders on a drive are kept by their place on it");
        Check(drive.Summary == "Connected. Indexed: Site" && (drive with { Connected = false }).Title("T7") == "T7 (offline)", "a drive says what is indexed, and when it is away");
        Check(WorkspaceText.CloudNote(1) == "1 file is only in the cloud, not on this PC, so Lasso has not read it." && WorkspaceText.CloudNote(0) == null && WorkspaceText.CloudAction(3) == "Download 3 Files to This PC", "files only in the cloud are counted");
        Check(WorkspaceText.DriveNotice(["T7"], []) == "T7 connected. Open Lasso to index a drive or choose folders." && WorkspaceText.DriveNotice([], []) == null, "a drive coming is told once");
        var now = new DateTime(2026, 12, 20, 12, 0, 0);
        Check(WorkspaceText.Ago(now.AddSeconds(-20), now) == "just now" && WorkspaceText.Ago(now.AddMinutes(-1), now) == "1 minute ago" && WorkspaceText.Ago(now.AddDays(-3), now) == "3 days ago", "times read as people say them");
    }

    private static void Marks()
    {
        var mark = MarkInfo.Parse(Parse("""{"id":"m","kind":"edit","agent":{"id":"agent:claude-code","name":"Claude"},"tool":"Claude Code","model":"opus","askedBy":{"you":true},"written":200,"kept":150,"editedInside":50,"editors":[{"name":"Sam"},{"name":"Me","you":true}]}"""))!;
        Check(mark is { Headline: "Written by Claude", Detail: "opus · Claude Code", AskedBy: "You", KeptPercent: 75 } && mark.EditedWords == "25% edited by you and Sam", "a mark says who wrote it and who changed it");
        Check(mark.Style.Key == "claude" && AgentStyle.Of("agent:codex", "Codex").Key == "chatgpt", "each AI has one look, whatever its tool is called");
        Check((mark with { RecordedElsewhereBy = "Dana" }).Evidence.EndsWith("on Dana’s computer.", StringComparison.Ordinal), "a record from elsewhere says whose");
        var pasted = Unrecorded.Parse("pastedAtOnce", Parse("""{"burst":{"words":120,"seconds":4}}"""));
        Check(pasted.Facts[0] == "120 words appeared in a save 4 seconds after the one before, faster than anyone types.", "words that came at once say how fast");
        var unverified = Unrecorded.Parse("unverified", Parse("""{"arrival":{"savedBy":"Sam","after":"Dana"},"traces":[{"agent":"ChatGPT","evidence":"utm_source=chatgpt.com"}]}"""));
        Check(unverified.Facts is ["Added after Dana’s Lasso last saw this document.", "Word says Sam saved it last.", "It holds a link ChatGPT cited: its address carries utm_source=chatgpt.com.", _], "words nobody recorded say only what is known");
        Check(AiSource.OfPage("chatgpt.com/c/1", "msedge.exe") is { Agent: "ChatGPT", Tool: "chatgpt.com" } && AiSource.OfPage("https://x.com/i/grok?x=1", "chrome.exe")?.Agent == "Grok" && AiSource.OfPage("https://notclaude.ai", "chrome.exe") == null && AiSource.OfPage("file:///C:/claude.ai", "chrome.exe") == null, "an AI is known by its own site");
        Check(AiSource.OfApp("claude.exe")?.AgentId == "agent:claude" && AiSource.OfApp("lechat.exe")?.Tool == "the Le Chat app" && AiSource.OfApp("notepad.exe") == null, "or by its app");
        Check(Snippet.Pasted("one\r\ntwo ", "x one\ntwo") == new TextRange(2, 9) && Snippet.Pasted("gone", "nothing") == null, "pasted words are found whatever their line breaks became");
    }

    private static void Prompts()
    {
        static string? Prompt(string text) => WriterPrompt.Find(text)?.Instruction;
        Check(Prompt("\\Write a message detailing the budget") == "Write a message detailing the budget" && WriterPrompt.Find("\\Write a note")?.Length == 13, "a line begun with a backslash is a prompt");
        Check(WriterPrompt.Find("Thanks for the update. \\Summarise the budget") is { Instruction: "Summarise the budget", Length: 21 }, "the sentences before it stay");
        Check(Prompt("First line\n  \\ draft a reply") == "draft a reply" && Prompt("\\Write a note. Keep it to two lines") == "Write a note. Keep it to two lines", "spaces are not asked, and a prompt may run on");
        Check(Prompt("\\Compare C:\\Users and D:\\Data") == "Compare C:\\Users and D:\\Data" && Prompt("the path is C:\\Users\\adel") == null && Prompt("a\\b") == null, "a path is not a prompt");
        Check(Prompt("\\") == null && Prompt("\\ ") == null && Prompt("\\a") == null && Prompt("\\\\server\\share") == null && Prompt("\\{bold}") == null, "a lone backslash, a share or a bracket is not a prompt");
        Check(Prompt("\\Write a note\nand then") == null && WriterPrompt.Find("👍 Done. \\Thank them 🙏") is { Instruction: "Thank them 🙏" } thanks && thanks.Length == "\\Thank them 🙏".Length, "a prompt ends with its line, and is counted as the field counts it");
    }

    private static void Lines()
    {
        var saved = new List<string>();
        var ledger = new TipLedger([], seen => saved = seen);
        var now = new DateTime(2026, 12, 20);
        Check(!ledger.Offers(FeatureTip.Writer, now) && ledger.Offers(FeatureTip.Loop, now), "the writer's tip waits for the first one");
        ledger.MarkSeen(FeatureTip.Typing);
        ledger.ClosedAt = now;
        Check(!ledger.Offers(FeatureTip.Writer, now.AddSeconds(5)) && ledger.Offers(FeatureTip.Writer, now.AddSeconds(30)) && !ledger.Offers(FeatureTip.Typing, now) && saved is ["Typing"], "and for a quiet moment, and none is shown twice");
        var lines = new ThinkingLines(0);
        Check(!lines.Lookup("Reading a…", 0.5) && lines.Advance(1.6) && lines.Shown == "Reading a…" && !lines.Lookup("Reading a…", 4) && lines.Advance(4) && lines.Shown == "Drafting…", "what a writer is doing stays up long enough to read");
        Check(ThinkingLines.Line("reading", "C:\\Work\\Budget.xlsx") == "Reading Budget.xlsx…" && ThinkingLines.Line("searching", "") == "Searching your files…", "and names the file");
        static double Wide(string text) => text.Length;
        Check(GhostLayout.Fit("the design load", 40, Wide) == "the design load" && GhostLayout.Fit("the design load", 12, Wide) == "the design…" && GhostLayout.Fit("\nnext", 40, Wide) == null, "grey text keeps whole words on its line");
        var sections = ShortcutCatalog.Windows(Parse("""{"sections":[{"title":"Card","note":"Mac","windowsNote":"PC","shortcuts":[{"action":"Insert","keys":"Tab","windows":"Tab"},{"action":"Force Touch","keys":"x"}]},{"title":"Only Mac","shortcuts":[{"action":"a","keys":"b"}]}]}"""));
        Check(sections is [{ Title: "Card", Note: "PC", Rows: [("Insert", "Tab")] }], "the shortcuts listed are the ones this app answers to");
    }

    private static CheckEvent Event(string json) => CheckEvent.Read(Parse(json))!;
    private static void DocumentCheck()
    {
        var report = CheckReport.Read(Parse("""
            {"path":"C:\\Docs\\Bridge memo.docx","status":"checked","supported":true,"characters":1200,"aiShare":0.004,"noRecordShare":0.25,"pastedBlocks":1,"traceCount":2,
             "shares":[{"owner":"author","name":"Sam","characters":895,"share":0.746},{"owner":"ai","agentId":"agent:claude","name":"Claude","characters":5,"share":0.004},{"owner":"noRecord","characters":300,"share":0.25},{"owner":"later"}],
             "record":{"state":"signed","by":"Dana","writtenAt":"2026-10-08T12:00:00Z","unchanged":false},"properties":{"lastSavedBy":" Sam "},
             "marks":[{"id":"m","kind":"writer","agent":{"id":"agent:claude","name":"Claude"},"prompt":"<b>Draft</b>","written":5,"kept":5}],
             "spans":[{"markId":"m","text":"steel <script>","start":40},{"markId":"gone","text":"x","start":1}],
             "unverified":[{"text":"brought in","start":10,"arrival":{"savedBy":"Sam"}}],"authored":[{"text":"First words","start":0,"by":"Sam"}],
             "activity":[],"activityEarlier":3}
            """))!;
        Check(report is { Name: "Bridge memo.docx", IsMissing: false, Shares.Length: 3 } && report.PdfName == "Bridge memo provenance report.pdf", "a report is named by its file, and skips owners it does not know");
        Check(string.Join("|", report.Passages.Select(passage => passage.Text)) == "First words|brought in|steel <script>", "its passages are in reading order, the author's among them");
        Check(CheckReport.Percent(0.004) == "<1%" && CheckReport.Percent(0) == "0%" && CheckReport.Percent(0.746) == "75%" && report.Shares[0].Label == "Sam, the author" && report.Shares[2].Label == "No record", "a sliver reads as under one percent");
        Check(report.Signer.Column == "Dana" && report.Signer.Line.EndsWith("The signature is valid. Words have changed since it was signed.", StringComparison.Ordinal) && report.Facts.Length == 4, "it says who signed it, and what else the file says");
        Check(report.Summary == $"{1200:N0} characters, not counting spaces." && report.ActivityNote == "3 earlier saves not listed." && report.PassagesTitle == "3 marked passages", "it counts what it holds");
        var paper = CheckPaper.Html(report, new(2026, 12, 20, 0, 0, 0, TimeSpan.Zero));
        Check(!paper.Contains("<script") && !paper.Contains("<b>Draft") && paper.Contains("steel &lt;script&gt;") && paper.Contains("&lt;b&gt;Draft"), "nothing in a file becomes part of the printed page");

        var ai = Event("""{"kind":"ai","id":"1","at":"2026-10-08T12:00:00Z","mark":{"id":"m","kind":"writer","hostApp":"Word","agent":{"id":"agent:claude","name":"Claude"},"prompt":"Draft it","written":1500,"kept":750,"editedInside":750}}""");
        Check(ai.Title == $"Answered a prompt in Word · {1500:N0} characters" && ai is { Note: "Draft it", Actor.Kind: ActorKind.Ai, Outcome: { State: OutcomeState.Partial, Text: "50% still as Claude wrote it, the rest edited since" }, DetailsTitle: "See execution details" }, "an AI's run says what it did and what is left");
        Check(Event("""{"kind":"save","change":"MODIFIED","source":"WATCHER","actor":{"name":"Teo","type":"HUMAN_SELF"},"lines":{"added":3,"removed":1},"changeId":"c"}""") is { Title: "Saved · 3 lines added, 1 removed", HasDetails: false, ChangeId: "c", Actor.You: true, When: "Time not recorded" }, "a plain save needs no details");
        Check(Event("""{"kind":"save","change":"MODIFIED","source":"WATCHER","actor":{"name":"Teo"},"unverified":{"characters":90,"savedBy":"Sam","after":"Dana"}}""") is { Title: "Saved · 90 characters with no record", Actor.Name: "Sam", Outcome.State: OutcomeState.Unknown, Details: [_, { Label: "Word names:" }, { Value: "Signed by Dana’s Lasso" }] }, "words from elsewhere are told by whom Word names");
        Check(Event("""{"kind":"save","pastedAtOnce":{"characters":900,"words":1,"seconds":1}}""") is { Title: "Saved · 1 word appeared at once", Actor.Kind: ActorKind.Unknown, Outcome.State: OutcomeState.Warning, Details: [{ Value: "1 second after the save before" }] }, "words that came at once are pointed out");
        Check(Event("""{"kind":"signed","by":"Dana","valid":false}""") is { Title: "AI record signed, then changed", Outcome.State: OutcomeState.Warning } && Event("""{"kind":"created","by":"Sam","app":"Word"}""") is { Title: "Created", Details.Length: 2 } && CheckEvent.Read(Parse("""{"kind":"later"}""")) == null, "signing and the file's own properties are told, and what is not known is skipped");
        Check(new CheckActor("Sam", ActorKind.Person).Tint == new CheckActor("SAM", ActorKind.Person).Tint, "a name always takes the same colour");

        static CheckReport Row(string name, double ai) => new(name, name) { AiShare = ai, Supported = true };
        var sorted = CheckResult.Sorted([Row("b10.docx", 0.5), Row("b9.docx", 0.5), Row("a.docx", 0.9)], CheckColumn.AiShare, false);
        Check(string.Join(" ", sorted.Select(row => row.Name)) == "a.docx b9.docx b10.docx" && CheckResult.Sorted(sorted, CheckColumn.Name, false)[0].Name == "b10.docx", "the table sorts by any column, ties by name");
        Check(CheckResult.Read(Parse("""{"files":[{"path":"/a"},{"name":"no path"}],"truncated":true,"limit":1}""")).TableNote == "1 document, the first 1 found. Drop fewer at once to check the rest.", "a long folder says it was cut short");
    }

    private static void Opening()
    {
        static string? Notepad(string name) => name == "notepad.exe" ? @"C:\Windows\System32\notepad.exe" : null;
        static string? Everything(string name) => @"C:\Apps\" + name;
        Check(OpenRules.Program("/work/Budget.xlsx", @"C:\Office\EXCEL.EXE", Everything) == @"C:\Office\EXCEL.EXE", "a document opens in the program Windows opens it with");
        foreach (var script in new[] { "a.js", "a.PY", "a.bat", "a.ps1", "a.sh", "a.vbs", "a.hta", ".cmd" })
            Check(OpenRules.Program(script, @"C:\Windows\System32\wscript.exe", Notepad) == @"C:\Windows\System32\notepad.exe", script + " opens to be read, not run");
        Check(OpenRules.Program("a.js", @"C:\Apps\Code.exe", Notepad) == @"C:\Apps\Code.exe" && OpenRules.Program("a.js", "python.exe", Everything) == @"C:\Apps\Code.exe", "an editor already chosen is kept, and one installed comes before Notepad");
        Check(OpenRules.Program("setup.exe", @"C:\setup.exe", Everything) == null && OpenRules.Program("a.lnk", null, Everything) == null && OpenRules.Program("a.py", "python.exe", _ => null) == null, "a program is never opened, nor a script with no editor to show it");
        Check(OpenRules.IsEditor(@"C:\x\code.EXE") && !OpenRules.IsEditor(@"C:\x\python.exe") && !OpenRules.IsEditor(null), "an editor is known by its program's name");
    }
}
