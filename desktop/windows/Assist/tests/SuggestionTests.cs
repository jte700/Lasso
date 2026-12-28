using System.Text.Json;
using Lasso.Windows.Core;
using static Checks;

/// <summary>Reading the server's answers, and the files and apps they are for.</summary>
static class SuggestionTests
{
    private static Prediction Parse(object prediction, string text, params string[] projects)
    {
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(new { prediction }));
        return PredictionParser.Parse(document.RootElement, text, projects.ToHashSet());
    }

    private static string At(object candidate)
    {
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(candidate));
        return PredictionParser.Location(document.RootElement);
    }

    public static void Run()
    {
        Group("parsing", Parsing);
        Group("locations", Locations);
        Group("files and apps", Files);
    }

    private static void Parsing()
    {
        const string text = "I was looking at the revenue";
        var variables = Parse(new { claims = new[] { new { type = "STUDY_VARIABLE", start = 21, end = 28, partial = true, text = "revenue",
            candidates = Enumerable.Range(1, 5).Select(i => new { id = "o" + i, versionId = "v" + i, snapshotId = "s1", label = i == 1 ? "Revenue" : "Revenue " + i,
                valueText = "inferred numeric variable; observed range 5 to 69", path = "income-statement.xlsx" }) } } }, text, "p").Suggestions;
        Check(variables.Count == 5 && variables[0].InsertText == "Revenue" && variables[0].VersionId == "v1", "keeps all five rows; Tab inserts a column's name, never its description");
        Check(variables.All(row => row.Replacement?.Start == 21 && row.Replacement.TypedText == "revenue"), "each replaces the words typed");
        Check(variables[0].TableNavigable && variables[0].SheetPickable, "a spreadsheet's rows open its cells");

        var ranked = Parse(new
        {
            workspaceRevision = 7, workspaceHeading = "Values for Costs",
            sourceContext = new { hasRowMates = true, source = new { id = "file", snapshotId = "s", projectId = "a", label = "Costs" } },
            workspaceCompletions = new object[]
            {
                new { replacementText = "Second", detail = "Row 2 · Total", rankOrder = 2, claimStart = 4, claimEnd = 5, matchedWords = new[] { "Second" },
                    dependencyCandidate = new { id = "o2", projectId = "a", path = "Costs.csv", valueText = "200", anchor = new { kind = "table-cell", rowIndex = 3, columnIndex = 1, sheet = "Q3" } } },
                new { replacementText = "First", rankOrder = 0, claimStart = 4, claimEnd = 5, dependencyCandidate = new { id = "o1", projectId = "a", path = "Costs.csv", valueText = "100", narrowable = true },
                    change = new { kind = "edited", previousValue = "90", currentValue = "100" } },
                new { replacementText = "Hidden", claimStart = 4, claimEnd = 5, dependencyCandidate = new { id = "o3", projectId = "off", path = "Costs.csv" } },
                new { replacementText = "Stale", claimStart = 40, claimEnd = 50, dependencyCandidate = new { id = "o4", projectId = "a", path = "Costs.csv" } },
            },
        }, "The s", "a", "b");
        Check(string.Join(",", ranked.Suggestions.Select(row => row.InsertText)) == "First,Second", "one ranked order; rows of folders switched off, or for other text, are dropped");
        Check(ranked.Suggestions[0] is { Detail: "100 · was 90", Narrowable: true, ProjectId: "a" }, "a changed value says what it was");
        Check(ranked.Suggestions[1] is { Detail: "Row 2 · Total", Location: "Q3!B3", TableNavigable: true, SheetPickable: true, DetailDescribesSource: true }, "a cell is placed on its sheet");
        Check(ranked is { WorkspaceRevision: "7", Heading: "values for costs", HasRowMates: true, Focus.ObjectId: "file" }, "the card's focus and heading are read");

        var sentence = Parse(new { completion = new { insertText = " rose by 4%", source = new { path = "Notes/a.md", projectId = "a" },
            dependencyCandidate = new { id = "s1", path = "Notes/a.md", anchor = new { kind = "line-range" }, metadata = new { componentType = "TEXT_EXCERPT" } } } }, "Revenue", "a").Suggestions.Single();
        Check(sentence is { SentenceContinuation: true, IsShareable: false, OpensPassagePicker: true, PassageObjectId: "s1" }, "a sentence continues without linking, and opens its document");
        var quote = Parse(new { claims = new[] { new { type = "QUOTED_PHRASE", start = 8, end = 17, candidates = new[] { new { id = "v", completionText = "ck\" (Standup.mov, 0:07)", label = "Standup.mov",
            path = "Standup.mov", quotedPhrase = "loading dock", anchor = new { kind = "video-time", time = 7.4 } } } } } }, "He said \"loading do", "a").Suggestions.Single();
        Check(quote is { InsertText: "\"loading dock\" (Standup.mov, 0:07)", JoinsTyping: true, VideoTime: 7.4, Location: "0:07", PreviewText: "loading dock", Replacement.Start: 8 }, "a quote is rewritten from its opening mark");
        Check(Parse(new { }, "x", "a").Suggestions.Count == 0 && PredictionParser.Parse(default, "x", new HashSet<string>()).Suggestions.Count == 0, "an empty answer offers nothing");
        var orphan = new { workspaceCompletions = new[] { new { replacementText = "One", claimStart = 0, claimEnd = 1, dependencyCandidate = new { id = "o" } } } };
        Check(Parse(orphan, "o", "a").Suggestions.Count == 1 && Parse(orphan, "o", "a", "b").Suggestions.Count == 0, "a row that names no folder is only trusted when one is on");
        Check(ranked.Suggestions[0].CasedFor("The s") == "first" && (ranked.Suggestions[0] with { Verbatim = true }).CasedFor("The s") == "First" && (sentence with { Verbatim = true }).CasedFor("x") == " rose by 4%", "code is never re-cased");
    }

    private static void Locations()
    {
        Check(At(new { anchor = new { rowIndex = 12, columnIndex = 27 } }) == "AB12", "columns past Z have two letters");
        Check(At(new { anchor = new { pageNumber = 4 } }) == "p. 4" && At(new { anchor = new { }, metadata = new { pageNumber = 5 } }) == "p. 5", "a PDF's page");
        Check(At(new { anchor = new { sheet = "Q3", rowKey = "Rent" } }) == "Q3 · Rent" && At(new { anchor = new { slideNumber = 3 } }) == "Slide 3", "a row's name and a slide");
        Check(At(new { anchor = new { kind = "line-range", lineStart = 3, lineEnd = 9 } }) == "Lines 3–9" && At(new { anchor = new { kind = "line-range", lineStart = 3 } }) == "Line 3", "lines of code");
        Check(At(new { label = "Bracket Ø8 hole depth", anchor = new { kind = "cad-property" }, metadata = new { entityName = "Bracket" } }) == "Ø8 hole depth", "a measurement is placed by its feature");
        Check(PredictionParser.TimeLabel(2.9) == "0:02" && PredictionParser.TimeLabel(760) == "12:40" && PredictionParser.TimeLabel(3723) == "1:02:03", "times read as a player shows them");
    }

    private static void Files()
    {
        Check(SourceIdentity.Key(@"Finance\.\Q3\..\Costs.CSV", "o") == "file:finance/costs.csv" && SourceIdentity.Key(" ", "o") == "object:o", "one key per file, however its path is spelled");
        var root = Directory.CreateTempSubdirectory("lasso-logic-").FullName;
        try
        {
            var folder = Directory.CreateDirectory(Path.Combine(root, "folder")).FullName;
            File.WriteAllText(Path.Combine(folder, "in.txt"), "in");
            File.WriteAllText(Path.Combine(root, "out.txt"), "out");
            Check(SourceIdentity.LocalFile(folder, "in.txt")?.EndsWith("in.txt") == true, "a file of the folder opens");
            Check(SourceIdentity.LocalFile(folder, "../out.txt") == null && SourceIdentity.LocalFile(folder, Path.Combine(root, "out.txt")) == null &&
                SourceIdentity.LocalFile(folder, "none.txt") == null && SourceIdentity.LocalFile("folder", "in.txt") == null, "nothing outside it does");
            try { Directory.CreateSymbolicLink(Path.Combine(folder, "link"), root); }
            // Windows lets only administrators and developer machines make links.
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return; }
            Check(SourceIdentity.LocalFile(folder, "link/out.txt") == null, "not even through a link inside the folder");
        }
        finally { Directory.Delete(root, true); }

        var apps = new SuggestionApps([], [], "Lasso", 3);
        Check(apps.NoteTyping("notepad") && !apps.NoteTyping("NOTEPAD") && !apps.NoteTyping("lasso") && !apps.NoteTyping(""), "an app is listed once; Lasso never is");
        Check(apps.SetAllowed("notepad", false) && !apps.Allows("Notepad") && apps.Allows("winword") && apps.Summary == "1 off", "an app switched off gets nothing");
        apps.NoteTyping("winword"); apps.NoteTyping("chrome"); apps.NoteTyping("slack");
        Check(apps.Listed.SequenceEqual(["notepad", "chrome", "slack"]), "past the limit the oldest goes, never one switched off");
    }
}
