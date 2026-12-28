using System.Text.Json;
using Lasso.Windows.Core;
using static Checks;

/// <summary>What the card shows of a source, and where it stands beside the caret.</summary>
static class PreviewTests
{
    private static DocumentPreview? Parse(object root)
    {
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(root));
        return DocumentPreview.Parse(document.RootElement);
    }
    private static object Source(string? value = null) => new { filename = "Costs.xlsx", valueText = value, location = "—", objectType = "CELL" };

    public static void Run()
    {
        Group("previews", Previews);
        Group("models", Models);
        Group("markdown", Markdown);
        Group("placement", Placement);
    }

    private static void Previews()
    {
        var table = Parse(new
        {
            source = Source("19250"), path = "Finance/Costs.xlsx", history = new[] { new { value = "19250" }, new { value = "18900" }, new { value = "18900" }, new { value = "18400" } },
            preview = new { kind = "table", location = "Q3!B4", columns = new[] { "A", "B" }, headers = new[] { "Item", "Amount" }, moreRows = 12, openAt = new { sheet = "Q3", cell = "B4" },
                rows = new[] { new { rowNumber = 4, cells = new[] { new { value = "Rent", cited = false }, new { value = "19,250", cited = true } } } } },
        })!;
        Check(table.Rows.Single() is { Number: 4, IsCited: true } && table.Headers[1] == "Amount" && table.MoreRows == 12, "a table keeps its cited cell");
        Check(table.Location == "Q3!B4 · 18400 → 18900 → 19250" && table.PreviousValue == "18900", "a value's history reads oldest first, each once");
        Check(table.OpenAt is { Sheet: "Q3", Cell: "B4" }, "the file opens at the cell");
        Check(Parse(new { source = Source(), preview = new { kind = "pdf" } })!.UnavailableReason != null &&
            Parse(new { source = Source(), preview = new { kind = "pdf", fileUrl = "/f", pageNumber = 3 } })!.Pdf is { Page: 3 }, "a PDF opens on its page, or says why not");
        var code = Parse(new { source = Source(), preview = new { kind = "text", format = "plain", lines = new[] { new { value = "const a = 1;", lineNumber = 7, cited = true } } } })!;
        Check(code.Blocks.Single() is { LineNumber: 7, Cited: true, Type: "line" }, "lines keep their numbers");
        var deck = Parse(new { source = Source(), preview = new { kind = "slide", slideNumber = 2, deck = new { slides = new object[] { new { number = 1, title = " " }, new { number = 2, title = "Revenue" } } } } })!;
        Check(deck.Deck?.Label(2) == "Slide 2 of 2 · Revenue" && deck.Deck.Label(1) == "Slide 1 of 2", "slides are named");
        Check(Parse(new { preview = new { } }) == null && Parse(new { source = Source(), preview = (object?)null })?.Location == "", "an answer without a source shows nothing");
        Check(string.Join(",", WordMarks.Find(["Pool", "pool", "raised"], "Pool raised, spool, POOL").Select(range => range.Start)) == "0,5,20", "matched words are marked whole, in any case");
    }

    private static void Models()
    {
        using var document = JsonDocument.Parse("""
            {"preview":{"bounds":{"minX":0,"minY":0,"maxX":200,"maxY":100},"focusBounds":{"minX":0,"minY":0,"maxX":100,"maxY":50},"view":"Isometric","selected":{"label":"Bracket"},
            "orbit":{"azimuth":0.7853981633974483,"elevation":0.6154797086703873,"pivot":[0,0,0]},
            "elements":[{"label":"Bracket","selected":true,"lines":[[[0,0],[10,0]]],"edges":[[[0,0,0],[0,0,10]]],
              "cylinders":[{"center":[0,0,0],"axis":[0,0,1],"xdir":[1,0,0],"ydir":[0,1,0],"radius":2,"h0":0,"h1":5}]},
              {"label":"Bad","polygons":[[[0,0],[1,1]]]}]}}
            """);
        var model = ModelPreview.Parse(document.RootElement.Get("preview"))!;
        Check(model.Elements.Length == 1 && model.Orbit != null && model.SelectedLabel == "Bracket", "shapes too small to draw are left out");
        var fitted = model.Fit(220, 120)!.Value;
        Check(Math.Abs(fitted.Scale - 2) < 1e-9 && fitted.Center == new Point2(50, 25) && fitted.Axes == null, "the cited part fills the view");
        var front = new ModelCamera(0, 0);
        var lines = model.Elements[0].LinesFrom(front.Axes);
        Check(lines.Length == 3 && Math.Abs(lines[0][1].Y - 10) < 1e-9 && Math.Abs(Math.Abs(lines[1][0].X) - 2) < 1e-9, "a cylinder is outlined at its sides from where it is seen");
        Check(model.Elements[0].LinesFrom(new ModelCamera(0, Math.PI / 2).Axes).Length == 1, "seen end on it has no sides");
        var over = front.Orbited(-Math.PI / 2, 9);
        Check(Math.Abs(over.Azimuth - 1.5 * Math.PI) < 1e-9 && over.Elevation < Math.PI / 2, "turning goes round, tilting stops short of over the top");
        Check(model.Fit(220, 120, model.Orbit!.Value.Camera)!.Value is { Axes: null } same && Math.Abs(same.Center.X - 50) < 1e-9, "the sent view is unchanged until it is turned");
        Check(model.ZoomRange(220, 120) is { Least: < 1, Most: >= 10 }, "it zooms out past the whole part and in ten times");
        Check(model.Caption(false, false).Contains("Drag to rotate") && model.Caption(true, true).StartsWith("Rotated view"), "the caption says how to turn it");
        Check(ModelPreview.Parse(default) == null, "no geometry is no model");
    }

    private static void Markdown()
    {
        string Runs(string text) => string.Join("|", InlineMarkdown.Parse(text).Select(run => $"{run.Style}:{run.Text}"));
        Check(Runs("a **b _c_** `d*` ~~e~~") == "Plain:a |Bold:b |Bold, Italic:c|Plain: |Code:d*|Plain: |Strike:e", "nested styles: " + Runs("a **b _c_** `d*` ~~e~~"));
        Check(Runs("[Docs](https://x.test) \\*no\\*") == "Link:Docs|Plain: *no*", "links show their words, and escapes are plain");
        Check(Runs("snake_case_name 2 * 3 * 4") == "Plain:snake_case_name 2 * 3 * 4", "underscores in names and loose stars are text: " + Runs("snake_case_name 2 * 3 * 4"));
    }

    private static void Placement()
    {
        CardPlacement At(double x, double top, double scale = 1) => CardPlacement.Beside(x, top, top + 20, 760 * scale, 396 * scale, 0, 0, 1920, 1040, scale);
        Check(At(600, 700) is { PointerAtTop: false, Left: 516, Top: 302, PointerX: 84 }, "the card stands above the caret, its pointer on it");
        Check(At(600, 100) is { PointerAtTop: true, Top: 122 }, "with no room above it hangs below");
        Check(At(5, 700) is { Left: 0, PointerX: 32 } && At(1900, 700) is { Left: 1160, PointerX: 728 }, "at the screen's sides the pointer keeps clear of the corners");
        Check(At(600, 900, 1.5) is { PointerX: 126, Left: 474 }, "everything grows with the screen's scale");
        Check(CardPlacement.Beside(100, 200, 220, 760, 900, 0, 0, 800, 600).Top == 0, "a card taller than the room starts at the top");
    }
}
