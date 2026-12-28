using System;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

/// <summary>An answer that said no, with the server's own words for it.</summary>
internal sealed class ApiException(int status, string message) : Exception(message) { public int Status => status; }

/// <summary>Lasso's own server on this PC, with this launch's key. Never through a proxy.</summary>
internal sealed class LassoApi : IDisposable
{
    private readonly HttpClient client;
    public Uri Server { get; }
    public string Token { get; }

    public LassoApi(Uri server, string token)
    {
        Server = server;
        Token = token;
        client = new(new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false }) { BaseAddress = server, Timeout = Timeout.InfiniteTimeSpan };
        if (token.Length > 0) client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
    }

    public static string Escape(string? value) => Uri.EscapeDataString(value ?? "");

    public async Task<JsonElement> SendAsync(HttpMethod method, string path, object? body = null, double seconds = 30, CancellationToken token = default)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(seconds));
        using var request = new HttpRequestMessage(method, path);
        if (body != null) request.Content = JsonContent.Create(body);
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, limit.Token).ConfigureAwait(false);
        var bytes = await response.Content.ReadAsByteArrayAsync(limit.Token).ConfigureAwait(false);
        JsonElement json = default;
        try { using var document = JsonDocument.Parse(bytes.Length == 0 ? "{}"u8.ToArray() : bytes); json = document.RootElement.Clone(); }
        catch (JsonException) when (!response.IsSuccessStatusCode) { }
        if (response.IsSuccessStatusCode) return json;
        var error = json.Get("error");
        throw new ApiException((int)response.StatusCode, error.ValueKind == JsonValueKind.String ? error.GetString()! : error.Str("message") ?? "Lasso couldn’t do that.");
    }

    public Task<JsonElement> GetAsync(string path, CancellationToken token = default, double seconds = 30) => SendAsync(HttpMethod.Get, path, null, seconds, token);
    public Task<JsonElement> PostAsync(string path, object? body = null, CancellationToken token = default, double seconds = 30) =>
        SendAsync(HttpMethod.Post, path, body ?? new { }, seconds, token);

    /// <summary>An answer that is not sent again while it has not changed: null when the tag still names it.</summary>
    public async Task<(JsonElement Json, string? Tag)?> GetTaggedAsync(string path, string? known, CancellationToken token = default)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(60));
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (known != null) request.Headers.TryAddWithoutValidation("If-None-Match", known);
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, limit.Token).ConfigureAwait(false);
        if (response.StatusCode == System.Net.HttpStatusCode.NotModified) return null;
        var bytes = await response.Content.ReadAsByteArrayAsync(limit.Token).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode) throw new ApiException((int)response.StatusCode, "Lasso couldn’t read its library.");
        using var document = JsonDocument.Parse(bytes);
        return (document.RootElement.Clone(), response.Headers.TryGetValues("ETag", out var tags) ? tags.FirstOrDefault() : null);
    }

    /// <summary>Tells the server which external drives are here, which only this app may do.</summary>
    public async Task SyncDrivesAsync(object volumes, string driveToken)
    {
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var request = new HttpRequestMessage(HttpMethod.Post, "api/drives/sync") { Content = JsonContent.Create(volumes) };
        request.Headers.Add("x-lasso-drive-token", driveToken);
        using var response = await client.SendAsync(request, limit.Token).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode) throw new ApiException((int)response.StatusCode, "The drives could not be updated.");
    }

    /// <summary>Sends or replaces a file, such as the person's picture.</summary>
    public async Task PutBytesAsync(string path, byte[] bytes, string type)
    {
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        using var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = new MediaTypeHeaderValue(type);
        using var response = await client.PutAsync(path, content, limit.Token).ConfigureAwait(false);
        if (response.IsSuccessStatusCode) return;
        string? message = null;
        try { using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(limit.Token).ConfigureAwait(false)); message = document.RootElement.Get("error").Str("message") ?? document.RootElement.Str("error"); }
        catch (JsonException) { }
        throw new ApiException((int)response.StatusCode, message ?? "That file couldn’t be used.");
    }

    /// <summary>A file the server serves, such as a slide's picture.</summary>
    public async Task<byte[]> BytesAsync(string path, CancellationToken token = default, double seconds = 60)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(seconds));
        using var response = await client.GetAsync(path, limit.Token).ConfigureAwait(false);
        if (!response.IsSuccessStatusCode) throw new ApiException((int)response.StatusCode, "Lasso couldn’t open that file.");
        return await response.Content.ReadAsByteArrayAsync(limit.Token).ConfigureAwait(false);
    }

    /// <summary>An answer read as it is written, such as an AI writer's.</summary>
    public async Task<Stream> StreamAsync(string path, object body, CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(body) };
        var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
        if (response.IsSuccessStatusCode) return await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
        using (response)
        {
            string? message = null;
            try { using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(token).ConfigureAwait(false)); var error = document.RootElement.Get("error"); message = error.Str("message") ?? document.RootElement.Str("error"); }
            catch (JsonException) { }
            throw new ApiException((int)response.StatusCode, message ?? "The writer couldn’t start.");
        }
    }

    /// <summary>The faults of a request that callers answer with a message or by doing nothing.</summary>
    public static bool IsExpected(Exception error) => error is ApiException or HttpRequestException or OperationCanceledException or JsonException or IOException or ObjectDisposedException;

    public void Dispose() => client.Dispose();
}
