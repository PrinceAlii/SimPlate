using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;
using Microsoft.Net.Http.Headers;
using SimPlate.Adapter.Protocol;

namespace SimPlate.Host.Lan;

public sealed partial class BridgeServer
{
    private static string ContentTypeFor(string name) => Path.GetExtension(name).ToLowerInvariant() switch
    {
        ".pdf" => "application/pdf",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".tif" or ".tiff" => "image/tiff",
        _ => "application/octet-stream",
    };

    private async Task ListFoldersAsync(HttpContext context, RequestSource source)
    {
        var result = _files.ListFolders(BearerCredential(context), source.Address);
        if (!result.IsSuccess)
        {
            await HttpErrors.Write(context, result.Error!, bearerProtected: true);
            return;
        }
        MarkAuthenticated(context);
        var folders = new JsonArray(result.Value!.Select(f => (JsonNode)new JsonObject { ["id"] = f.Id, ["name"] = f.Name }).ToArray());
        await HttpErrors.WriteJson(context, StatusCodes.Status200OK, HttpErrors.Checked("folder-list", new JsonObject { ["schemaVersion"] = "1.0", ["folders"] = folders }));
    }

    private async Task ListEntriesAsync(HttpContext context, RequestSource source, string folderId)
    {
        var query = context.Request.Query;
        if (query.Count > 1 || (query.Count == 1 && !query.ContainsKey("path")) || query["path"].Count > 1)
        {
            await HttpErrors.Write(context, StatusCodes.Status400BadRequest, HttpErrors.BadRequest);
            return;
        }
        var result = _files.List(BearerCredential(context), source.Address, folderId, query["path"].FirstOrDefault() ?? "");
        if (!result.IsSuccess)
        {
            await HttpErrors.Write(context, result.Error!, bearerProtected: true);
            return;
        }
        MarkAuthenticated(context);
        var entries = new JsonArray(result.Value!.Select(e =>
        {
            var entry = new JsonObject { ["name"] = e.Name, ["isDirectory"] = e.IsDirectory, ["lastModified"] = WireTime.Format(e.LastModified) };
            if (e.Length is { } length) entry["length"] = length;
            return (JsonNode)entry;
        }).ToArray());
        await HttpErrors.WriteJson(context, StatusCodes.Status200OK, HttpErrors.Checked("folder-entries", new JsonObject { ["schemaVersion"] = "1.0", ["entries"] = entries }));
    }

    /// <summary>
    /// Streams one file with range support, so a reader can fetch a large PDF in parts. The file handle belongs to the calling device:
    /// revoking the device aborts the HTTP connection. Closing the file alone would not cut a transfer whose client has stopped reading,
    /// because that write stays blocked and the file is never read again.
    /// </summary>
    private async Task ServeFileAsync(HttpContext context, RequestSource source, string folderId, string relativePath)
    {
        var opened = _files.Open(BearerCredential(context), source.Address, folderId, relativePath);
        if (!opened.IsSuccess)
        {
            await HttpErrors.Write(context, opened.Error!, bearerProtected: true);
            return;
        }
        MarkAuthenticated(context);
        var handle = opened.Value!;
        // Disposing the registration waits for a callback that is running, so the abort never reaches a later request on the same context.
        using var onRevoked = handle.Revoked.UnsafeRegister(static state => ((HttpContext)state!).Abort(), context);
        try
        {
            var etag = new EntityTagHeaderValue($"\"{handle.Length:x}-{handle.LastModified.UtcTicks:x}\"");
            // A file is shown by a reader that holds the credential, so the response is a download for any other use.
            context.Response.Headers.ContentDisposition = "attachment";
            context.Response.Headers.CacheControl = "private, no-cache";
            await Results.Stream(handle.Content, ContentTypeFor(handle.Name), null, handle.LastModified, etag, enableRangeProcessing: true).ExecuteAsync(context);
        }
        finally
        {
            handle.Dispose();
        }
    }
}
