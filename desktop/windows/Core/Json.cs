using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace Lasso.Windows.Core;

/// <summary>Forgiving reads of the server's answers: a missing or differently typed field is absent, never an error.</summary>
public static class Json
{
    public static JsonElement Get(this JsonElement value, string name) =>
        value.ValueKind == JsonValueKind.Object && value.TryGetProperty(name, out var found) ? found : default;

    public static bool IsObject(this JsonElement value) => value.ValueKind == JsonValueKind.Object;

    public static string? Str(this JsonElement value, string name) =>
        value.Get(name) is { ValueKind: JsonValueKind.String } found ? found.GetString() : null;

    public static int? Int(this JsonElement value, string name) => value.Get(name) is { ValueKind: JsonValueKind.Number } found
        ? found.TryGetInt32(out var whole) ? whole : found.TryGetDouble(out var real) && System.Math.Abs(real) < int.MaxValue ? (int)real : null : null;

    public static double? Num(this JsonElement value, string name) =>
        value.Get(name) is { ValueKind: JsonValueKind.Number } found && found.TryGetDouble(out var real) && double.IsFinite(real) ? real : null;

    public static bool? Bool(this JsonElement value, string name) => value.Get(name).ValueKind switch
    {
        JsonValueKind.True => true, JsonValueKind.False => false, _ => null,
    };

    public static IEnumerable<JsonElement> Items(this JsonElement value, string name) =>
        value.Get(name) is { ValueKind: JsonValueKind.Array } found ? found.EnumerateArray() : [];

    public static string[] Strings(this JsonElement value, string name) =>
        value.Items(name).Where(item => item.ValueKind == JsonValueKind.String).Select(item => item.GetString()!).ToArray();

    /// <summary>The first of the values with something in it.</summary>
    public static string FirstText(params string?[] values) =>
        values.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value) && value != "—") ?? "";
}
