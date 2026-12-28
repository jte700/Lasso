using Lasso.Windows.Assist;
using static Checks;

MemoryTests.Run();
KeyRoutingTests.Run();
TypingTests.Run();
SuggestionTests.Run();
PreviewTests.Run();
PickerTests.Run();
LoopTests.Run();
HostTests.Run();

Group("clipboard links", () =>
{
    var html = SharedLinkFormats.HtmlClipboard("R&D 🌱", "https://example.test/d/abc?a=1&b=2");
    var bytes = System.Text.Encoding.UTF8.GetBytes(html);
    int Offset(string name) => int.Parse(System.Text.RegularExpressions.Regex.Match(html, name + @":(\d+)").Groups[1].Value);
    var fragment = System.Text.Encoding.UTF8.GetString(bytes[Offset("StartFragment")..Offset("EndFragment")]);
    Check(fragment.Contains("R&amp;D") && fragment.Contains("🌱") && fragment.Contains("&amp;b=2"), "Windows HTML clipboard format uses UTF8 byte offsets and escaped link text");
    Check(Offset("EndHTML") == bytes.Length, "Windows HTML clipboard end includes the full encoded document");
    Check(SharedLinkFormats.PlainText("Revenue", "https://example.test/d/a") == "Revenue (https://example.test/d/a)", "Plain editors retain the actual share URL");
});

return Report();
