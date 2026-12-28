using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Threading;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows;

// External drives: noticed as they come and go, and read only when the person says so.
internal sealed partial class LassoHost
{
    private sealed record Volume(string id, string name, string rootPath);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool GetVolumeNameForVolumeMountPointW(string mount, StringBuilder name, uint length);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);

    private readonly DispatcherTimer driveTimer = new() { Interval = TimeSpan.FromSeconds(5) };
    private Volume[] announced = [];
    private DateTime? drivesSynced;
    private bool scanning, driveTimerWired;
    private DriveNotice? notice;

    internal IReadOnlyList<ExternalDrive> Drives { get; private set; } = [];
    internal bool HasUnreadDrive { get; private set; }

    private void StartDrives()
    {
        if (!driveTimerWired) { driveTimerWired = true; driveTimer.Tick += (_, _) => _ = ScanDrives(); }
        (announced, drivesSynced) = ([], null);
        driveTimer.Start();
        _ = ScanDrives();
    }

    private void StopDrives() => driveTimer.Stop();

    private async Task ScanDrives()
    {
        if (scanning || Api is not { } api || server is not { } host) return;
        scanning = true;
        try
        {
            var volumes = await Task.Run(External);
            var changed = !volumes.SequenceEqual(announced);
            if (Api != api || !changed && drivesSynced is { } last && DateTime.UtcNow - last < TimeSpan.FromMinutes(1)) return;
            await api.SyncDrivesAsync(new { volumes }, host.DriveToken);
            var first = drivesSynced == null;
            string[] added = volumes.Where(volume => announced.All(old => old.id != volume.id)).Select(volume => volume.name).ToArray(), removed = announced.Where(old => volumes.All(volume => volume.id != old.id)).Select(old => old.name).ToArray();
            (announced, drivesSynced) = (volumes, DateTime.UtcNow);
            if (!first && added.Length + removed.Length == 0) return;
            await RefreshDrives();
            await RefreshWorkspace();
            // Drives already there when Lasso started are news only while a choice about them waits.
            if (first ? Drives.Any(drive => drive.Decision != null) : true) Announce(WorkspaceText.DriveNotice(first ? Drives.Where(drive => drive.Decision == "connected").Select(drive => drive.Name).ToArray() : added, first ? Drives.Where(drive => drive.Decision == "disconnected").Select(drive => drive.Name).ToArray() : removed));
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
        finally { scanning = false; }
    }

    /// <summary>Drives that are removable or on an external bus. Network and system drives are not.</summary>
    private static Volume[] External()
    {
        var found = new List<Volume>();
        foreach (var drive in DriveInfo.GetDrives())
        {
            try
            {
                if (drive.DriveType is not (DriveType.Removable or DriveType.Fixed) || !drive.IsReady || drive.DriveType == DriveType.Fixed && !IsExternalBus(drive.Name)) continue;
                var name = new StringBuilder(64);
                if (!GetVolumeNameForVolumeMountPointW(drive.RootDirectory.FullName, name, 64)) continue;
                var label = drive.VolumeLabel is { Length: > 0 } given ? given : $"Drive {drive.Name.TrimEnd('\\')}";
                found.Add(new("windows-volume:" + name.ToString().Trim('\\', '?').ToLowerInvariant(), label, drive.RootDirectory.FullName));
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        return found.GroupBy(volume => volume.id).Where(group => group.Count() == 1).Select(group => group.First()).OrderBy(volume => volume.id, StringComparer.Ordinal).ToArray();
    }

    /// <summary>Whether a fixed disk hangs on USB, FireWire or an SD slot, as most external disks do.</summary>
    private static bool IsExternalBus(string drive)
    {
        // No access rights are asked for: reading the disk's description needs none.
        using var device = CreateFileW(@"\\.\" + drive.TrimEnd('\\'), 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (device.IsInvalid) return false;
        var description = new byte[1024];
        // All zeros is STORAGE_PROPERTY_QUERY for the device's own description.
        return Describe(device, new byte[12], description) && BitConverter.ToInt32(description, 28) is 4 or 7 or 12 or 13; // IEEE 1394, USB, SD, MMC
    }

    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "DeviceIoControl")]
    private static extern bool DeviceIoControlBytes(Microsoft.Win32.SafeHandles.SafeFileHandle device, uint code, byte[] input, uint inputSize, byte[] output, uint outputSize, out uint returned, IntPtr overlapped);
    private static bool Describe(Microsoft.Win32.SafeHandles.SafeFileHandle device, byte[] input, byte[] output) =>
        DeviceIoControlBytes(device, 0x002D1400, input, (uint)input.Length, output, (uint)output.Length, out var returned, IntPtr.Zero) && returned >= 32;

    internal async Task RefreshDrives()
    {
        if (Api is not { } api) return;
        try
        {
            var drives = (await api.GetAsync("api/drives", lifetime.Token, 5)).Items("drives").Select(ExternalDrive.Parse).OfType<ExternalDrive>().ToArray();
            if (Api != api) return;
            Drives = drives;
            Notify();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
    }

    internal string[] DriveNames() => WorkspaceText.DistinctNames(Drives.Select(drive => (drive.Name, drive.RootPath)).ToArray());

    private void Announce(string? message)
    {
        if (message == null || disposed) return;
        HasUnreadDrive = true;
        tray.Pulse("Lasso: " + message);
        DismissDriveNotice();
        notice = new(message, OpenDrives, DismissDriveNotice);
        notice.Open(tray.Place);
    }

    private void DismissDriveNotice() { notice?.Close(); notice = null; }

    internal void OpenDrives()
    {
        HasUnreadDrive = false;
        DismissDriveNotice();
        panel.Expand("More", "External Drives");
        if (Drives.FirstOrDefault(drive => drive.Decision != null) is { } waiting) panel.Expand("Drive " + waiting.Id);
        ShowPanel();
        _ = RefreshDrives();
        Notify();
    }

    internal void IndexDrive(ExternalDrive drive, bool whole)
    {
        string[]? paths = ["."];
        if (!whole)
        {
            if (ChooseFolders($"Choose Folders on {drive.Name}", drive.RootPath) is not { Length: > 0 } folders) return;
            paths = drive.RelativePaths(folders);
            if (paths == null) { ShowError("Lasso indexes this drive only from folders on it.", $"Choose folders on {drive.Name}."); return; }
        }
        var message = whole ? $"Indexing {drive.Name}…" : paths.Length == 1 ? $"Indexing {Path.GetFileName(paths[0])}…" : $"Indexing {paths.Length} folders on {drive.Name}…";
        _ = Change(HttpMethod.Post, $"api/drives/{LassoApi.Escape(drive.Id)}/index", new { paths, actor = WorkspaceText.Actor }, message, "The Drive Couldn’t Be Updated", answersWithWorkspace: false);
    }

    internal void DecideDrive(ExternalDrive drive, string action)
    {
        if (action == "remove")
        {
            var (question, details) = drive.RemovalQuestion(drive.Name);
            if (!Confirm(question, details, "Remove Saved Data")) return;
        }
        var message = action switch { "dismiss" => $"Leaving {drive.Name} unindexed…", "keep" => $"Keeping {drive.Name}’s saved index…", _ => $"Removing {drive.Name}’s saved data…" };
        _ = Change(HttpMethod.Post, $"api/drives/{LassoApi.Escape(drive.Id)}/decision", new { action }, message, "The Drive Couldn’t Be Updated", answersWithWorkspace: false);
    }
}
