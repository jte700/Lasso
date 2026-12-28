using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media.Imaging;

namespace Lasso.Windows.Assist;

/// <summary>
/// Borrows the clipboard for one paste, on the UI thread, and puts back what was there unless
/// something else was copied meanwhile. History and other PCs are told to leave it out.
/// </summary>
internal sealed class BorrowedClipboard
{
    private readonly DataObject saved = new();
    private readonly uint sequence;
    private readonly bool hadData;

    private BorrowedClipboard(Action<DataObject> fill)
    {
        var before = GetClipboardSequenceNumber();
        if (Clipboard.GetDataObject() is { } previous)
            foreach (var format in previous.GetFormats(false))
            {
                object? value;
                // One unreadable format, such as a closed app's, does not lose the rest.
                try { value = previous.GetData(format, false); } catch (Exception error) when (error is ExternalException or OutOfMemoryException) { continue; }
                if (value is MemoryStream stream) value = new MemoryStream(stream.ToArray());
                if (value != null) { saved.SetData(format, value); hadData = true; }
            }
        if (GetClipboardSequenceNumber() != before) throw new InvalidOperationException("The clipboard changed. Try inserting again.");
        var content = new DataObject();
        fill(content);
        content.SetData("ExcludeClipboardContentFromMonitorProcessing", new MemoryStream(new byte[4]));
        content.SetData("CanIncludeInClipboardHistory", new MemoryStream(new byte[4]));
        content.SetData("CanUploadToCloudClipboard", new MemoryStream(new byte[4]));
        Clipboard.SetDataObject(content, true);
        sequence = GetClipboardSequenceNumber();
    }

    internal static BorrowedClipboard Link(string label, string url) => new(content =>
    {
        content.SetData(DataFormats.Html, SharedLinkFormats.HtmlClipboard(label, url));
        content.SetData(DataFormats.UnicodeText, SharedLinkFormats.PlainText(label, url));
    });
    internal static BorrowedClipboard Text(string text) => new(content => content.SetData(DataFormats.UnicodeText, text.ReplaceLineEndings("\r\n")));
    internal static BorrowedClipboard Picture(BitmapSource picture) => new(content =>
    {
        content.SetImage(picture);
        var png = new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(picture));
        var stream = new MemoryStream();
        png.Save(stream);
        content.SetData("PNG", stream);
    });

    internal bool Unchanged => GetClipboardSequenceNumber() == sequence;

    internal async Task RestoreAsync()
    {
        await Task.Delay(650);
        if (!Unchanged) return;
        try { if (hadData) Clipboard.SetDataObject(saved, true); else Clipboard.Clear(); }
        catch (ExternalException) { /* Another application owns the clipboard. */ }
    }

    [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
}
