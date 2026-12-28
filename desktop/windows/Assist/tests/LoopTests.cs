using System.Text.Json;
using Lasso.Windows.Core;
using static Checks;

/// <summary>The Loop's lists, words, network and review inbox. The cases follow desktop/tests/main.swift.</summary>
static class LoopTests
{
    internal static JsonElement Parse(string json) => JsonDocument.Parse(json).RootElement;
    private static string Source(string id, string directory, string path, string modified, string created, string used, string counts, double activity, string kind = "spreadsheet") => $$"""
        {"id":"{{id}}","directoryId":"{{directory}}","path":"{{path}}","name":"{{LoopFormat.Name(path)}}","kind":"{{kind}}","size":2048,"modifiedAt":{{modified}},"createdAt":{{created}},"lastUsedAt":{{used}},"counts":{{counts}},"activeShares":{{(id == "a" ? 1 : 0)}},"activity":{{activity.ToString(System.Globalization.CultureInfo.InvariantCulture)}}}
        """;
    private const string None = """{"tabs":0,"opens":0,"visits":0,"shares":0,"references":0}""";
    private static LoopOverview Overview(double use = 1) => LoopOverview.Read(Parse($$$$"""
        {"generatedAt":"2026-10-22T12:00:00.123Z","truncated":false,
         "directories":[
           {"id":"d1","name":"Finance","rootPath":"C:\\Users\\me\\Finance","kind":"folder","active":true,"available":true,"offline":false,"fileCount":2,"listedCount":2,"createdAt":"2026-01-01T00:00:00Z","addedAt":"2026-09-01T00:00:00Z","lastEditedAt":"2026-10-20T10:00:00.000Z","lastUsedAt":null,"activity":0.5},
           {"id":"d2","name":"Models","rootPath":"C:\\Models","kind":"folder","active":true,"available":true,"offline":false,"fileCount":2,"listedCount":2,"createdAt":"2026-02-01T00:00:00Z","addedAt":null,"lastEditedAt":"2026-10-21T10:00:00.000Z","lastUsedAt":"2026-10-22T09:00:00Z","activity":0.2},
           {"id":"d3","name":"Outlook","rootPath":"","kind":"app","active":true,"available":true,"offline":false,"fileCount":0,"listedCount":0,"createdAt":null,"addedAt":"2026-10-01T00:00:00Z","lastEditedAt":null,"lastUsedAt":null,"activity":0}],
         "sources":[
           {{{{Source("a", "d1", "Reports/Budget.xlsx", "\"2026-10-19T10:00:00Z\"", "\"2026-03-01T00:00:00Z\"", "\"2026-10-21T00:00:00Z\"", """{"tabs":1,"opens":0,"visits":2,"shares":0,"references":0}""", 0.9 * use)}}}},
           {{{{Source("b", "d1", "Reports/Actuals.xlsx", "\"2026-10-20T10:00:00Z\"", "\"2026-02-01T00:00:00Z\"", "null", None, 0)}}}},
           {{{{Source("c", "d2", "Bracket.step", "null", "null", "\"2026-10-22T09:00:00Z\"", None, 0.4 * use, "model")}}}},
           {{{{Source("d", "d2", "Old/Plate 10.step", "\"2026-10-01T10:00:00Z\"", "\"2026-04-01T00:00:00Z\"", "null", None, 0, "model")}}}}],
         "history":[{"id":"e1","directoryId":"d1","at":"2026-10-20T10:00:00.000Z","change":"edited","path":"Reports/Actuals.xlsx","previousPath":null,"fileId":"b","actor":{"name":"Dana Walker","type":"HUMAN_SELF"},"source":"WATCHER","valueChanges":{"count":1,"recalculated":0,"first":{"label":"Total","before":"18400","after":"19250","beforeDisplay":"18,400","afterDisplay":"19,250"}}},
                    {"id":"e2","directoryId":"d2","at":"2026-10-10T10:00:00.000Z","change":"directory-added","path":null,"previousPath":null,"fileCount":2},
                    {"id":"e3","directoryId":"d1","at":"2026-10-19T10:00:00.000Z","change":"edited","path":"Reports/Budget.xlsx","fileId":"a","actor":{"name":"Claude Code","type":"AI_AGENT"},"source":"AGENT_EDIT","textChanges":{"added":2,"removed":1,"unit":"line"}}],
         "historyTruncated":false,
         "links":{"outgoing":[{"id":"l1","kind":"OBJECT","token":"t","url":"http://127.0.0.1:4319/d/t","directoryId":"d1","path":"Reports/Budget.xlsx","fileId":"a","name":"Budget.xlsx","locator":null,"scope":"DOCUMENT","status":"active","drifted":true,"createdAt":"2026-10-22T10:00:00Z","expiresAt":"2026-10-24T10:00:00Z"}],
                  "received":[{"id":"x1","url":"https://share.example/d/9","directoryId":"d1","path":"Notes.md","receivedAt":"2026-10-22T10:00:00Z"}]},
         "review":[{"id":"r1","kind":"changed","title":"Linked value changed","directoryId":"d1","path":"Reports/Budget.xlsx","fileId":"a","documents":["Memo.md","Plan.md"],"detail":"Changed.","before":"18400","after":"19250","beforeDisplay":"18,400","claim":"Costs rose"}],
         "reviewTotal":7,"reviewTruncated":true,"dismissedReviewCount":2,
         "network":{"edges":[{"from":"a","to":"c","kind":"mention","weight":0.75,"reasons":[{"from":"a","text":"Bracket.step"}]},
            {"from":"a","to":"b","kind":"link","weight":2,"reasons":[{"from":"b","text":"18,400"}],"status":"STALE","linkCount":5,
             "links":[{"id":"k1","status":"STALE","documentFileId":"b","text":"18400","linkedValue":"18400","currentValue":"19250","linkedDisplay":"18,400","currentDisplay":"19,250"},{"id":"k2","status":"LINKED","documentFileId":"b","text":"Total load"}]}]}}
        """));

    public static void Run()
    {
        Group("the Loop's workbooks and solids", Books);
        Group("review passages", Highlights);
        Group("the first-time tour", Tour);
        Group("review marks", Marks);
        Group("the terminal's screen", Terminal);
        Group("the Loop's lists", Lists);
        Group("the Loop's words", Words);
        Group("the Loop's network", Network);
        Group("the review inbox", ReviewInbox);
        Group("reviews", Reviews);
        Group("the Loop's files", Files);
    }

    private static void Lists()
    {
        var overview = Overview();
        string Ids(IEnumerable<LoopSource> sources) => string.Concat(sources.Select(source => source.Id));
        string Names(LoopOrder order) => string.Join(",", order.Sorted(overview.Directories).Select(directory => directory.Name));
        Check(overview.Sources.Count == 4 && overview.History[1].FileCount == 2 && overview.Outgoing[0].ExpiresAt != null && overview.Sources[2].ModifiedAt == null && overview.ReviewTotal == 7, "The Loop reads the server's overview, with its nulls");
        Check(Names(LoopOrder.LastEdited) == "Models,Finance,Outlook" && Names(LoopOrder.RecentlyUsed) == "Models,Finance,Outlook" && Names(LoopOrder.Oldest) == "Finance,Models,Outlook" && Names(LoopOrder.Newest) == "Outlook,Models,Finance", "directories follow each order, undated ones last");
        Check(Ids(LoopOrder.LastEdited.Sorted(overview.Sources)) == "badc" && Ids(LoopOrder.Oldest.Sorted(overview.Sources)) == "badc" && Ids(LoopOrder.RecentlyUsed.Sorted(overview.Sources)) == "cadb", "files sort by their own order");
        Check(overview.Sources[0].Counts.Summary == "Tabbed once · Viewed twice" && overview.Sources[1].Counts.Summary == "Not used yet", "use is said in words");
        Check(LoopFormat.Natural.Compare("Part 2", "Part 10") < 0 && LoopFormat.Natural.Compare("a", "B") < 0 && LoopFormat.Natural.Compare("Plan", "Plan 1") < 0, "names sort the way File Explorer sorts them");
        Check(string.Join(",", LoopLists.Pinned([.. overview.Directories], ["d3"]).Select(directory => directory.Id)) == "d3,d1,d2", "pinned directories come first");
        Check(LoopUse.Used.Keeps(overview.Sources[0]) && !LoopUse.Used.Keeps(overview.Sources[1]) && LoopUse.Shared.Keeps(overview.Sources[0]) && !LoopUse.Shared.Keeps(overview.Sources[2]), "In use and Shared keep what they say");

        var top = LoopRank.After(null, true)!;
        Check(top.MostFirst && LoopRank.After(top, true) is { MostFirst: false } bottom && LoopRank.After(bottom, true) == null && LoopRank.After(top, false) is { ByUse: false, MostFirst: true }, "a column ranks the top, then the bottom, then everything again");
        Check(Ids(top.Ranked(overview.Sources))[0] == 'a' && Ids(new LoopRank(false, false).Ranked(overview.Sources)) == "dabc", "ranking puts undated files last either way");
        Check(top.Caption(31) == "Top 30 of 31 files · most used first" && top.Caption(1) == "1 file · most used first", "a ranked list says how much of it shows");

        var summary = new LoopSummary(overview, null, LoopFormat.Date("2026-10-22T12:00:00Z"));
        Check(summary is { Total: 4, ChangedThisWeek: 2, ActiveLinks: 1, Drifted: 1, Expiring: 1 } && summary.Kinds["model"] == 2, "the counts over the list cover the week and the links");
        Check(summary.LinksHelp == "1 working link · 1 drifted · 1 expires soon · Show links", "the link count explains itself");
        Check(new LoopSummary(overview, "d2", LoopFormat.Date("2026-10-22T12:00:00Z")) is { Total: 2, ChangedThisWeek: 0, AllLinks: 0 }, "one directory counts only its own");

        var tree = new LoopTree(overview.Sources.Where(source => source.DirectoryId == "d2"));
        Check(string.Join(",", tree.Rows(_ => false).Select(row => row.Name)) == "Old,Bracket.step" && string.Join(",", tree.Rows(_ => true).Select(row => $"{row.Name}:{row.Depth}")) == "Old:1,Plate 10.step:2,Bracket.step:1", "a directory opens into folders, then files");

        var rows = LoopLists.SearchRows("bud", ["Finance"], ["old"], ["Budget.xlsx", "budget.xlsx", "Annual budget", "finance"]);
        Check(string.Join(",", rows.Select(row => row.Label)) == "bud,Budget.xlsx,Annual budget", "a search offers the words, then names starting with them, once each");
        Check(LoopLists.SearchRows(" ", ["a"], ["A", "b"], ["x"]) is [("b", LoopLists.RowKind.Recent)], "an empty search offers recent filters not already on");
        Check(string.Join(",", LoopLists.Adding(["1", "2", "3", "4"], "5")) == "2,3,4,5" && LoopLists.Matches(overview.Sources[0], "Finance", ["finance", "BUDGET", "spreadsheet"]) && !LoopLists.Matches(overview.Sources[0], "Finance", ["models"]), "every filter must match the name, folder, directory or kind");

        var activity = new LoopActivity(overview, "Dana Walker");
        Check(activity.Latest["d1"].Id == "e1" && !activity.Latest.ContainsKey("d2") && activity.Editors.Count == 2 && activity.Editors[0].Id == "self" && activity.Editors[1] is { Id: "agent:claude code", IsAI: true }, "the sidebar knows the latest change and who made changes");
        Check(activity.AllLinks == (0, 1) && activity.Waiting["d1"] == 1 && activity.WaitingFiles.Contains("a") && LoopActivity.LinkWords(1, 1, 0) == "1 link working · 1 changed since it was shared", "links and waiting files are counted");
        Check(activity.Preview("d1", LoopFormat.Date("2026-10-21T09:00:00Z")) != null && activity.Preview("d1", LoopFormat.Date("2026-10-21T11:00:00Z")) == null, "a directory's change is previewed for a day");
        Check(LoopActivity.Monogram("Client Files") == "CF" && LoopActivity.Monogram("payroll") == "PA" && LoopActivity.Monogram("x") == "X", "a directory has a two letter tag");
        Check(overview.Directories[0].Place(@"C:\Users\me", LoopFormat.Date("2026-10-01T00:00:00Z")) == @"~\Finance · Added 4 weeks ago", "a directory's page says where it is");

        var feed = new LoopFeed();
        Check(feed.Waiting(overview.History) == 0, "nothing waits before the list is read");
        feed.Begin(overview.History.Skip(1));
        Check(feed.Shown(overview.History).Count == 2 && feed.Waiting(overview.History) == 1, "a change that arrives while reading waits");
        feed.TakeIn(overview.History);
        Check(feed.Waiting(overview.History) == 0, "until it is asked for");

        var trail = new LoopTrail<string>(2);
        trail.Leave("a", "b"); trail.Leave("b", "b"); trail.Leave("b", "c");
        Check(trail.Back("c") == "b" && trail.CanGoForward && trail.Back("b") == "a" && !trail.CanGoBack && trail.Forward("a") == "b", "back and forward retrace the pages");
    }

    private static void Words()
    {
        var overview = Overview();
        Check(LoopFormat.Age(DateTimeOffset.Now.AddMinutes(-5)) == "5m" && LoopFormat.Ago(DateTimeOffset.Now.AddDays(-15)) == "2 weeks ago" && LoopFormat.Ago(DateTimeOffset.Now.AddHours(26)) == "in 1 day" && LoopFormat.Ago(null) == "Unknown", "ages are short in the sidebar and long elsewhere");
        Check(LoopFormat.Size(1) == "1 byte" && LoopFormat.Size(2048) == "2 KB" && LoopFormat.Size(1_250_000) == "1.3 MB" | LoopFormat.Size(1_250_000) == "1.2 MB", "sizes read as Windows people expect");
        Check(ChangeWords.Detail(overview.History[0], "Finance") == "Total 18,400 → 19,250" && ChangeWords.Detail(overview.History[1], "Models") == "2 files" && ChangeWords.Detail(overview.History[2], "Finance") == "2 lines added, 1 removed", "a change says what changed");
        Check(ChangeWords.Who(new("Lasso", "SYSTEM"), "WATCHER").Kind == ChangeWords.Maker.Disk && ChangeWords.Who(new("Lasso", "SYSTEM"), "REINDEX").Kind == ChangeWords.Maker.Lasso && ChangeWords.Who(new("Claude Code", "AI_AGENT"), "AGENT_EDIT") == (ChangeWords.Maker.Agent, "Claude Code"), "a change says who made it");
        Check(ChangeWords.Recorded("WATCHER") == "Saved on this PC" && ChangeWords.Recorded("SOME_NEW_SOURCE") == "Some new source", "and how it was recorded");
        Check(ChangeWords.Size(2048, 3072) == "2 KB → 3 KB" && ChangeWords.Size(2048, 2048) == "2 KB, unchanged" && ChangeWords.Size(2048, null) == "2 KB when removed" && ChangeWords.Size(null, null) == null, "and the size");
        var (dropped, added) = ChangeWords.ChangedWords("The total is 18,400 euros", "The total is 19,250 euros");
        Check(dropped is [(13, 6)] && added is [(13, 6)], "only the changed words of a line are marked");
        Check(ChangeWords.ChangedWords("alpha beta", "gamma delta") is { Dropped.Count: 0, Added.Count: 0 }, "a line rewritten whole is left to its colour");
        LoopChange.Line[] lines = [new("context", "x", 1, 1), new("remove", "rate 4", 2, null), new("remove", "gone", 3, null), new("add", "rate 5", null, 2)];
        Check(ChangeWords.Marks(lines) is { Count: 2 } marks && marks.ContainsKey(1) && marks.ContainsKey(3), "removed lines pair with the added ones after them");
        var change = LoopChange.Read(Parse("""
            {"change":{"id":"c","change":"edited","at":"2026-10-20T10:00:00Z","source":"AGENT_EDIT","actor":{"name":"ChatGPT","type":"AI_AGENT"},"initiatedBy":{"name":"Dana","type":"HUMAN_SELF"},"request":"Raise it","version":{"before":12,"after":13},"path":"a.xlsx","fileCount":1,
             "file":{"type":"xlsx","before":{"size":2048,"hash":"1"},"after":{"size":3072,"hash":"2"}},"values":[{"kind":"modified","label":"Total","place":"Q3!B4","before":"1","after":"2"},{"kind":"modified","before":"1","after":"2","recalculated":true}],"valueCount":3,"recalculatedCount":2,"movedCount":0,"bytesReleased":false,"files":[]}}
            """));
        Check(ChangeWords.Values(change) == "1 value changed · 2 recalculated" && ChangeWords.Fold(9, 1) == "9 formula cells recalculated from it" && change.Facts().Contains(("By", "ChatGPT, asked by Dana")) && change.Facts().Contains(("Directory version", "12 → 13")) && change.Facts().Contains(("Size", "2 KB → 3 KB")), "an opened change lists its facts and counts formula cells apart");
        Check(overview.Review[0].ChangeLine == "18,400 → 19250 · “Costs rose”" && overview.Review[0].CitedIn == "Memo.md and 1 more" && overview.Review[0].KindName == "Value changed", "a source that needs review says what changed and where it is cited");
    }

    private static void Network()
    {
        var overview = Overview();
        var network = LoopNetwork.Make(overview);
        Check(network.Nodes.Where(node => !node.IsHub).Select(node => node.Id).Order().SequenceEqual(["a", "b", "c"]) && network.Nodes.Where(node => node.IsHub).Select(node => node.Label).SequenceEqual(["Finance", "Models"]), "the network draws used and connected files around their directories");
        Check(network.Nodes.Zip(LoopNetwork.Make(overview).Nodes).All(pair => pair.First == pair.Second) && network.Nodes.All(node => Math.Abs(node.X) <= 1 && Math.Abs(node.Y) <= 1), "the same library is always laid out the same way, inside the page");
        int a = network.IndexOf("a")!.Value, b = network.IndexOf("b")!.Value, c = network.IndexOf("c")!.Value;
        Check(network.Lines.Any(line => line.Kind == "mention" && line.Crosses) && network.Health()[a] == LoopHealth.Changed && !network.Health().ContainsKey(c), "lines cross directories, and a stale link marks both ends");
        Check(network.Sentences(a, b) is ["Actuals.xlsx links “18,400” from Budget.xlsx"] && network.Sentences(a, c) is ["Budget.xlsx names Bracket.step"] && network.Where(a, c) == "Across Finance and Models" && network.Where(a, b) == "Within Finance", "a line says what joins two files");
        Check(network.Subtitle(false) == "3 files · 2 connections across 2 directories", "the page counts them");
        var quiet = LoopNetwork.Make(Overview(0), "d2", 1);
        Check(quiet.Nodes.Count(node => !node.IsHub) == 1, "the page is capped");
        var impact = LoopImpact.Make("a", overview.Edges);
        Check(impact.QuotedIn is [{ Other: "b", Count: 5, Health: LoopHealth.Changed }] && impact.Quotes.Length == 0 && impact.Related is [("c", ["mention"])] && LoopImpact.Summary(impact.QuotedIn, "document") == "1 document · 5 values · 1 changed", "a file lists what quotes it");
        Check(LoopImpact.Make("b", overview.Edges).Quotes.Length == 1 && impact.QuotedIn[0].Links[0].Words == "18,400 → 19,250" && impact.QuotedIn[0].Links[1].Words == "“Total load”", "and what it quotes");
    }

    private static readonly string Lists2 = """
        {"folders":[
          {"directoryId":"d1","name":"Webhooks","state":"open","files":3,"openThreads":1,"people":[{"id":"human:dana","name":"Dana Walker","type":"HUMAN_SELF"}],"paths":["crew.csv","backoff.ts","statement.xlsx"],"at":"2026-12-08T10:00:00.000Z","viewed":1},
          {"directoryId":"d2","name":"Budgets","state":"open","files":1,"people":[],"paths":["q3.xlsx"],"at":"2026-12-08T09:00:00Z","snooze":{"until":"2026-12-09T09:00:00Z"}},
          {"directoryId":"d3","name":"Empty","state":"empty","files":0,"people":[]},
          {"directoryId":"d4","name":"Site","state":"approved","files":2,"people":[{"id":"1","name":"Ana Ruiz"},{"id":"2","name":"Bo Chen"},{"id":"ai:chatgpt","name":"ChatGPT","type":"AI_AGENT"}],"approvedAt":"2026-12-08T11:00:00Z"}],
         "requests":[
          {"id":"r1","directoryId":"d1","number":3,"title":"Check the hours","state":"open","files":2,"reviewers":[{"name":"Sam Lee","email":"sam@acme.io"}],"paths":["crew.csv","backoff.ts"],"at":"2026-12-08T08:00:00Z","priority":"high","note":"Bo looks high.\nSee row 3.","openThreads":2},
          {"id":"r2","directoryId":"d1","number":4,"title":"","state":"open","files":1,"reviewers":[],"paths":["notes.md"],"at":"2026-12-08T11:30:00Z","priority":"low"}]}
        """;

    private static void ReviewInbox()
    {
        var items = Inbox.Read(Parse(Lists2));
        var by = items.ToDictionary(item => item.Id);
        string Ids(InboxTab tab, InboxSort sort, string search = "", string? keeping = null) => string.Join(",", Inbox.List(items, tab, sort, search, keeping).Select(item => item.Id));
        Check(by["folder:d1"].Tab == InboxTab.Open && by["folder:d2"].Tab == InboxTab.Snoozed && by["folder:d3"].Tab == null && by["folder:d4"].Tab == InboxTab.Approved, "each review sits under its tab");
        Check(by["folder:d1"] is { Title: "3 files edited", Preview: "crew.csv, backoff.ts and 1 more", FromWords: "Dana Walker" } && by["folder:d4"].FromWords == "Ana Ruiz +2", "a folder's row says what was edited and by whom");
        Check(by["request:r1"] is { Preview: "Bo looks high.", Folder: "Webhooks" } && by["request:r2"] is { Title: "Review #4", Preview: "notes.md" }, "a request's row shows its note, else its files");
        Check(Ids(InboxTab.Open, InboxSort.Newest) == "request:r2,folder:d1,request:r1" && Ids(InboxTab.Open, InboxSort.Oldest) == "request:r1,folder:d1,request:r2" && Ids(InboxTab.Open, InboxSort.Priority) == "request:r1,folder:d1,request:r2", "the three orders");
        Check(Ids(InboxTab.Open, InboxSort.Newest, "sam BACKOFF") == "request:r1" && Ids(InboxTab.Open, InboxSort.Newest, "", "folder:d3").Contains("folder:d3"), "a search needs every word, and a folder being written about stays listed");
        var open = Inbox.List(items, InboxTab.Open, InboxSort.Newest, "");
        Check(Inbox.Neighbour(open, "folder:d1", ["folder:d1"]) == "request:r1" && Inbox.Neighbour(open, "request:r1", ["request:r1", "folder:d1"]) == "request:r2" && Inbox.Neighbour([], "request:r2", ["folder:d1"]) == "request:r2", "the next review opens as one leaves");
        Check(Inbox.Range(open, "request:r1", "request:r2").Count() == 3 && Inbox.Step(open, "request:r1", 1) == "request:r1" && Inbox.Step(open, null, 1) == "request:r2", "ticks and arrows follow the list");
        var tuesday = new DateTime(2026, 12, 8, 10, 5, 0);
        System.Globalization.CultureInfo.CurrentCulture = System.Globalization.CultureInfo.GetCultureInfo("en-US");
        var choices = Inbox.Snoozes(tuesday);
        Check(choices.Select(choice => choice.Title).SequenceEqual(["Later today", "Tomorrow", "Next week", "Until the next save"]) && choices[0].When == "1:15 PM" && choices[1].When == "Wed 9:00 AM" && choices[2].When == "Mon, Dec 14" && choices[3].Until == null, "a review can be put off to four times");
        Check(Inbox.Snoozes(new(2026, 12, 8, 19, 0, 0))[0].Title == "Tomorrow" && Inbox.Snoozes(new(2026, 12, 13, 10, 0, 0))[^2].When == "Mon, Dec 21", "no later today in the evening, and Sunday's next week is not tomorrow");
        Check(Inbox.Until(choices[1].Until, tuesday) == "Until Wed 9:00 AM" && Inbox.Until(null, tuesday) == "Until the next save" && Inbox.Done("Approved", ["Site"]) == "Approved “Site”" && Inbox.Done("Snoozed", ["a", "b"]) == "Snoozed 2 reviews", "and says until when");
        var notices = LoopNotice.All(Overview(), items);
        Check(notices.Count == 4 && notices[0] is { Title: "Budget.xlsx", Priority: "high", IsReview: false } && notices[1].Detail == "2 files · for Sam Lee" && notices[^1] is { Title: "Webhooks", Priority: "low" } && notices.Count(notice => notice.Matches("webhooks")) == 1, "the bell lists sources, requests and edited folders");
    }

    private static void Reviews()
    {
        ReviewActor.MyName = "Dana Walker";
        var review = Review.Read(Parse("""
            {"review":{"directoryId":"d1","name":"Webhooks","state":"approved","base":{"version":3,"at":"2026-12-07T15:00:00Z","approvedBy":{"id":"human:desktop","name":"Desktop","type":"HUMAN_SELF"}},"current":{"version":6},"saves":3,"requests":0,
             "people":[{"id":"human:marcus","name":"Marcus Johnson"},{"id":"human:desktop","type":"HUMAN_SELF"}],"approval":{"id":"a1","by":{"id":"human:desktop"},"comments":1},"moreFiles":0,
             "files":[{"path":"backoff.ts","change":"edited","kind":"lines","viewed":true,"comments":2,"openThreads":1,"editors":[]},{"path":"crew.csv","change":"edited","kind":"sheet","viewed":false,"comments":0,"openThreads":0,"editors":[]},{"path":"gone.md","change":"removed","kind":"lines","viewed":false,"comments":0,"openThreads":0,"editors":[]}]}}
            """))!;
        var now = LoopFormat.Date("2026-12-08T17:00:00Z")!.Value.LocalDateTime;
        Check(ReviewWords.Headline(review, now) == "Marcus Johnson and you edited 3 files since you approved yesterday", "a review says who edited what since when");
        Check(review.ViewedCount == 1 && review.Unviewed == 1 && Review.NextUnviewed(review.Files, "backoff.ts") == "crew.csv" && Review.NextUnviewed(review.Files, "crew.csv") == null, "removed files need no look");
        Check(review.Files.Select(file => file.Group).SequenceEqual(["Open conversations", "To review", "Removed"]) && ReviewWords.Approved(review) == ("You approved these changes", "with 1 comment"), "files group by what is left to do");
        Check(Reviewer.From(" Dana.Kim@Studio.co").Name == "Dana Kim" && Reviewer.IsAddress("nour@acme.io") && !Reviewer.IsAddress("nour@acme"), "a reviewer is named from an address");
        Check(ReviewWords.SheetCounts((3, 2, 1, 0)) == "1 cell · 2 recalculated · 1 row added" && ReviewWords.IsPrompt("  \\fix") && !ReviewWords.HasWords(" \\ "), "a sheet counts typed cells apart, and a prompt starts with a backslash");
        var view = ReviewFileView.Read(Parse("""
            {"file":{"path":"backoff.ts","change":"edited","kind":"lines","code":true,"writable":true,"viewed":false,"valueCount":0,"lines":{"added":1,"removed":1,"truncated":false,"hunks":[{"lines":[{"kind":"context","text":"a","before":8,"after":8},{"kind":"remove","text":"b","before":9,"after":null},{"kind":"add","text":"c","before":null,"after":9}]}]},
             "threads":[{"id":"t2","path":"backoff.ts","state":"applied","anchor":{"kind":"line","line":9},"by":{"id":"human:desktop"},"applied":{"by":{"id":"agent:chatgpt","name":"ChatGPT","type":"AI_AGENT"}},"position":{"line":9},"place":"Line 9","comments":[{"id":"c1","author":{"id":"agent:chatgpt","name":"ChatGPT","type":"AI_AGENT"},"initiatedBy":{"id":"human:desktop"},"body":"Done"}]}]}}
            """))!;
        Check(view.HunkTitle(view.Hunks[0]) == "@@ -8,2 +8,2 @@" && view.Threads[0].Summary() == ("ChatGPT edited", "Line 9 · asked by Dana Walker") && view.Threads[0].IsClosed, "an AI's edit folds to the AI, the place and who asked");
        var cell = view.CellPlace("Q3", 4, 1, "12");
        Check(cell.Label == "Q3!B4" && cell.Anchor() is { Count: 5 } anchor && (string)anchor["kind"] == "cell" && (int)anchor["row"] == 4 && !anchor.ContainsKey("label") && view.SuggestsFirst(cell) && !view.SuggestsFirst(new(view.Path, "line", Current: "x")), "a comment hangs on a cell, and starts as a suggested value there");
    }

    private static void Files()
    {
        LoopSource File(string id, string path, bool code = false) => new(id, "d", path, LoopFormat.Name(path), "other", 10, null, null, null, null, new(0, 0, 0, 0, 0), 0, 0, code ? "code" : null, true);
        Check(LoopFiles.Viewer(File("1", "a.py", true)) == LoopViewer.Code && LoopFiles.Viewer(File("1", "a.md")) == LoopViewer.Text && LoopFiles.Viewer(File("1", "a.STEP")) == LoopViewer.Wireframe && LoopFiles.Viewer("ifc") == LoopViewer.Plan && LoopFiles.Viewer("zzz") == LoopViewer.Other, "each format opens in its viewer");
        LoopSource part = File("1", "Cad/Bracket.SLDPRT"), step = File("2", "Cad/bracket.step"), elsewhere = File("3", "bracket.step");
        Check(LoopFiles.Export(part, [part, elsewhere, step]) == step && LoopFiles.CadNote(part, step)!.StartsWith("Shown from bracket.step") && LoopFiles.CadNote(part, null)!.Contains("Save a STEP copy") && LoopFiles.CadNote(step, null) == null, "a CAD app's own file shows from an export beside it");
        Check(LoopFiles.NoEditor("dwg") == "No app on this PC edits .dwg files. Install AutoCAD to edit it." && LoopFiles.NoEditor("") == "No app on this PC edits this file.", "a file with no app says what would open it");
        Check(LoopFiles.GooglePage("gdoc", """{"url":"https://docs.google.com/document/d/1"}""") is { App: "Google Docs" } && LoopFiles.GooglePage("gdoc", """{"url":"https://evil.example/","doc_id":"ab-1"}""")!.Value.Page.ToString() == "https://drive.google.com/open?id=ab-1" && LoopFiles.GooglePage("gdoc", """{"doc_id":"a b"}""") == null && LoopFiles.GooglePage("gdoc", "nope") == null, "a Drive shortcut opens only Google's own pages");
    }

    private static void Books()
    {
        var book = LoopBook.Read(Parse("""{"sheets":[{"name":"Q3","columns":2,"rows":[["Item","Cost"],["Steel","42"],["Wood","7"]],"rowNumbers":[1,4,5]},{"name":"Q4","columns":1,"rows":[["x"]],"rowNumbers":[1],"truncated":true}],"version":"s2","versions":[{"snapshotId":"s2","at":"2026-12-01T10:00:00Z"},{"snapshotId":"s1","at":null,"available":false}],"changes":[{"sheet":"Q3","row":4,"column":1,"before":"40","beforeDisplay":"$40"},{"sheet":null,"row":5,"column":1,"before":""}]}"""), "a.xlsx")!;
        LoopAnchor At(string json) => LoopAnchor.Read(Parse(json))!;
        Check(book.Sheets.Length == 2 && book.Sheets[0].Cells.Cell(4, 1) == "42" && book.Sheets[1].Cells.Truncated && !book.Versions[1].Kept, "a workbook keeps its rows' own numbers and versions");
        Check(book.ChangedOn(0).Count == 2 && book.ChangedOn(0)[(4, 1)].Words == "was $40" && book.ChangedOn(0)[(5, 1)].Words == "was empty" && book.ChangedOn(1).Count == 0, "changed cells say what they were");
        Check(book.Place(At("""{"sheet":"Q3","rowIndex":1,"columnIndex":1}"""))!.Name == "B4" && book.Place(At("""{"rowIndex":0}"""))!.Name == null, "a cited cell is named by its place in the sheet");
        Check(book.Place(At("""{"sheet":"Q3","rowIndex":1,"columnIndex":1,"rowKey":"wood"}"""))!.Name == "B5" && book.Place(At("""{"sheet":"Gone","rowIndex":1}""")) == null && book.Place(At("""{"pageNumber":2}""")) == null, "a moved row is found by its key and a missing sheet is not guessed at");
        var passage = LoopPassage.Read(Parse("""{"kind":"edited","start":4,"end":9,"before":"slow","after":"quick"}"""));
        Check(passage.In("the quick fox") == new TextRange(4, 9) && passage.In("so the quick fox") == new TextRange(7, 12) && passage.In("quick, the quick") == null && passage.Words == "was “slow”", "a changed passage is tinted only where it surely stands");
        var solid = System.Text.Encoding.ASCII.GetBytes("solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid a");
        Check(LoopMesh.Read(solid, "stl") is { Corners.Length: 3, Points.Length: 9 }, "a written STL is read");
        var binary = new byte[84 + 50];
        BitConverter.GetBytes(1u).CopyTo(binary, 80);
        BitConverter.GetBytes(2.5f).CopyTo(binary, 96);
        Check(LoopMesh.Read(binary, "stl") is { Corners.Length: 3 } made && made.Points[0] == 2.5, "a binary STL is read");
        Check(LoopMesh.Read(System.Text.Encoding.ASCII.GetBytes("v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1/1 2/2 3/3 -1/4\nf 1 2 9"), "obj") is { Corners.Length: 6 }, "an OBJ's faces are cut into triangles and a broken one is left out");
        Check(LoopMesh.Read(System.Text.Encoding.ASCII.GetBytes("ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n"), "ply") is { Corners.Length: 3 } && LoopMesh.Read([1, 2, 3], "ply") == null, "a PLY is read and a broken one is not");
    }

    private static void Highlights()
    {
        Check(ReviewHighlight.Replacing("the \u201CQ3\u201D  figure", "See the \"Q3\"\nfigure - now", "it") == "See it - now", "highlighted words are found whatever their quotes and spacing");
        Check(ReviewHighlight.Replacing("absent", "See the figure", "it") == null && ReviewHighlight.Words("  a \n b ") == "a b" && ReviewHighlight.Words(" ") == null, "words that are not in the passage change nothing");
        ReviewPart Part(string id, string value, string? spot = null) => ReviewPart.Read(Parse($$"""{"objectId":"{{id}}","label":"L","place":"Page 2","value":"{{value}}","spot":{{spot ?? "null"}}}"""));
        var parts = new[] { Part("long", "Costs rose to 42 this year", """{"page":2,"bbox":{"x":0.1,"y":0.1,"width":0.5,"height":0.1}}"""), Part("short", "42", """{"page":2,"bbox":{"x":0.1,"y":0.8,"width":0.5,"height":0.1}}"""), Part("other", "42", """{"page":3}""") };
        Check(ReviewPart.Holding("42", 2, 0.2, 0.15, parts)?.ObjectId == "long" && ReviewPart.Holding("42", 2, 0.9, 0.5, parts)?.ObjectId == "short" && ReviewPart.Holding("42", 3, 0, 0, parts)?.ObjectId == "other" && ReviewPart.Holding("43", 2, 0, 0, parts) == null, "highlighted words belong to the passage under them");
        var some = parts[0].At("a.pdf", "42");
        Check(some.Suggestion("43") == ("Costs rose to 42 this year", "Costs rose to 43 this year") && some.Anchor()["highlighted"].Equals("42") && some.Heading == "Page 2 \u00B7 \u201C42\u201D" && parts[1].At("a.pdf").Suggestion("9") == ("42", "9"), "changing some words of a passage suggests the whole passage");
        Check((some with { Current = "gone" }).Suggestion("x") == null, "a passage that no longer holds the words takes no suggestion");
        Check(ReviewPart.Matching(parts, "42 page", ["other"]).Select(part => part.ObjectId).SequenceEqual(["other", "long", "short"]) && ReviewPart.Matching(parts, "rose", []).Count == 1, "values are filtered by every word, noted ones first");
        ReviewFile File(string path, bool viewed, int open, string change = "edited") => new(path, null, change, "lines", viewed, open, open, []);
        var files = Review.Ordered([File("a", true, 0), File("b", false, 0), File("c", false, 1), File("d", false, 0, "removed")]);
        Check(string.Concat(files.Select(file => file.Path)) == "cbad" && Review.Step(files, "c", 1) == "b" && Review.Step(files, "d", 1) == "d" && Review.Step(files, null, 1) == "c" && Review.Step([], "a", 1) == null, "files are stepped through as they are grouped");
        var pages = ReviewFileView.Read(Parse("""{"file":{"path":"x.docx","kind":"values","contentHash":"h","spots":[{"objectId":"o","editable":false}]}}"""))!;
        Check(pages.ShowsPages && !pages.Parts[0].Editable && !pages.SuggestsFirst(pages.Parts[0].At("x.docx")) && pages.Source("d", LoopOverview.Empty) is { ContentHash: "h", DirectoryId: "d" }, "a Word file with passages is shown as pages");
        var network = LoopNetwork.Empty;
        Check(network.Tag(0, 1) == null, "nothing joins files with no line between them");
    }

    private static void Marks()
    {
        var items = Inbox.Read(Parse("""
            {"folders":[{"directoryId":"d","name":"Work","state":"open","files":3,"paths":["a/b/x.txt","y.txt"]},{"directoryId":"e","name":"Old","state":"approved","files":1,"paths":["z.txt"]}],
             "requests":[{"id":"2","number":9,"directoryId":"d","title":"Later","state":"open","files":1,"paths":["a/c.txt"]},{"id":"1","number":4,"directoryId":"d","title":"First","state":"open","files":1,"paths":["y.txt"]}]}
            """));
        var marks = new ReviewMarks(items);
        Check(marks.At("d").Select(mark => (mark.Title, mark.Color)).SequenceEqual([("Edits to approve", 0), ("First", 1), ("Later", 2)]) && marks.At("e").Count == 0, "a directory's reviews are coloured by their place, its own edits first");
        Check(marks.At("d", "a").Select(mark => mark.Color).SequenceEqual([0, 2]) && marks.At("d", "a/b").Count == 1 && marks.At("d", "y.txt").Count == 2 && marks.At("d", "b").Count == 0, "a folder shows the reviews of everything inside it once");
        var tree = ReviewTree.Rows(["b/2.txt", "b/10.txt", "a.txt", "b/c/1.txt", "a.txt"]);
        Check(string.Join(",", tree.Select(row => $"{row.Depth}{row.Name}{(row.IsLast ? "." : "")}")) == "0b,1c,21.txt.,12.txt,110.txt.,0a.txt." && tree[2].Continues.SequenceEqual([true, true]), "a review's files are a tree, folders first, with lines that run on");
    }

    private static void Terminal()
    {
        var screen = new TerminalScreen(10, 3);
        screen.Feed("hello\r\nworld");
        Check(screen.Lines().SequenceEqual(["hello", "world", ""]) && screen.Cursor == (1, 5), "lines and the caret");
        screen.Feed("\r\nthree\r\nfour");
        Check(screen.Lines().SequenceEqual(["world", "three", "four"]) && screen.HistoryCount == 1 && TerminalScreen.Text(screen.Row(0)) == "hello", "rows that scroll off are kept above");
        screen.Feed("\u001b[2J\u001b[H\u001b[1;31mab\u001b[0m\u001b[38;2;1;2;3mc\u001b[48;5;232md");
        Check(screen.Row(1)[0].Style is { Bold: true, Foreground: { } red } && red.Shown() == (0xE0, 0x6C, 0x6C) && screen.Row(1)[2].Style is { Bold: false, Foreground: { } own } && own.Shown() == (1, 2, 3) && screen.Row(1)[3].Style.Background!.Value.Shown() == (8, 8, 8), "colours by name, number and value");
        screen.Feed("\u001b[H\u001b[K0123456789X");
        Check(screen.Lines()[0] == "0123456789" && screen.Lines()[1] == "X" && screen.Cursor == (1, 1), "a long line wraps at the edge");
        var bytes = System.Text.Encoding.UTF8.GetBytes("\u65E5e\u0301");
        screen.Feed("\u001b[2J\u001b[H");
        foreach (var each in bytes) screen.Feed([each]);
        Check(screen.Row(screen.HistoryCount)[0] is { Wide: true, Text: "\u65E5" } && screen.Row(screen.HistoryCount)[1].Text == "" && screen.Row(screen.HistoryCount)[2].Text == "e\u0301" && screen.Cursor == (0, 3), "letters split between reads, wide ones and marks");
        var said = new List<string>();
        screen.Reply += said.Add;
        screen.Feed("\u001b[6n\u001b[c\u001b[>c\u001b[?2004h\u001b[?2026h\u001b[?25l\u001b]0;title\u0007");
        Check(said.SequenceEqual(["\u001b[1;4R", "\u001b[?62;22c"]) && screen is { BracketedPaste: true, Holding: true, CursorShown: false } && screen.Cursor == (0, 3), "questions are answered and modes kept");
        var narrow = new TerminalScreen(10, 4);
        narrow.Feed("0123456789\r\nab");
        narrow.Resize(5, 4);
        Check(narrow.Lines().SequenceEqual(["01234", "56789", "ab", ""]) && narrow.Cursor == (2, 2), "a narrower pane wraps what is on it, the caret with its text");
        narrow.Resize(5, 2);
        Check(narrow.Lines().SequenceEqual(["56789", "ab"]) && narrow.HistoryCount == 1, "a shorter pane moves rows up");
        narrow.MoveBelowContent();
        Check(narrow.Lines().SequenceEqual(["ab", ""]) && narrow.Cursor == (1, 0), "a line of the pane's own goes below");
        narrow.BeginAfresh();
        Check(narrow.Lines().All(line => line.Length == 0) && narrow.HistoryCount == 3, "a new shell starts on a clean screen");
    }

    private static void Tour()
    {
        var time = new DemoTime(1, 10);
        Check(time.Ramp(0, 2) == 0.5 && time.Ramp(2, 3) == 0 && time.Ramp(0, 1) == 1 && new DemoTime(0.9, 10).Ramp(0, 1, DemoTime.Curve.Back) > 1 && time.Span(0, 3) == 1 && time.Fade == 1 && new DemoTime(10, 10).Fade == 0, "a demo's moments are eased");
        var path = new DemoPath((0, 0, 0), (1, 10, 20), (2, 10, 20));
        Check(path.Point(new(0.5, 3)) == (5, 10) && path.Point(new(1.5, 3)) == (10, 20) && path.Point(new(9, 3)) == (10, 20), "a demo's pointer rests at each key");
        Check(TourStep.All.Length == 4 && TourStep.All.All(step => step.Log.Zip(step.Log.Skip(1)).All(pair => pair.First.At < pair.Second.At) && step.Still < step.Loop && step.Log.All(line => !line.Text.Contains("Mac"))), "the tour's captions come in turn");
        LoopDirectory Folder(string id, bool active, bool app = false) => new(id, id, id, app, null, false, active, true, false, null, 0, 0, null, null, null, null, null, 0);
        LoopDirectory[] folders = [Folder("a", true), Folder("b", false), Folder("c", false, true)];
        var ticks = new DirectoryTicks();
        ticks.Meet(folders);
        Check(ticks.Count(folders) == 2 && ticks.Changes(folders).Length == 0, "directories come in ticked as they are");
        ticks.Toggle(folders[0]);
        ticks.Toggle(folders[1]);
        ticks.Toggle(folders[2]);
        Check(ticks.Changes(folders).SequenceEqual([("a", false), ("b", true)]) && ticks.Has(folders[2]), "ticks pause and resume, and an app's stays");
        ticks.Set(folders, false);
        Check(ticks.Count(folders) == 1, "all can be unticked at once");

        var square = Relief.Outline([(0, 0), (10, 0), (10, 10), (0, 10)]);
        Check(square(5, 5) == 5 && square(5, -2) == -2, "how far inside an outline a spot is");
        foreach (var back in new[] { false, true })
        {
            var mesh = Relief.Make(square, (-1, -1, 11, 11), 0.7, 2, 3, back);
            var way = back ? -1 : 1;
            Check(mesh.Points.All(point => point.Z * way >= -1e-9 && point.Z * way <= 3 + 1e-9 && point.X >= -1e-6 && point.X <= 10 + 1e-6) && mesh.Points.Any(point => Math.Abs(point.Z) > 2.99)
                && mesh.Normals.All(normal => Math.Abs(normal.X * normal.X + normal.Y * normal.Y + normal.Z * normal.Z - 1) < 1e-6 && normal.Z * way >= -1e-9), "an outline is puffed up into a soft solid");
            double area = 0;
            for (var i = 0; i < mesh.Triangles.Length; i += 3)
            {
                var (a, b, c) = (mesh.Points[mesh.Triangles[i]], mesh.Points[mesh.Triangles[i + 1]], mesh.Points[mesh.Triangles[i + 2]]);
                area += (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
            }
            Check(Math.Abs(area / 2 * way - 100) < 1.5, "every triangle faces out, and together they cover it");
        }
    }
}
