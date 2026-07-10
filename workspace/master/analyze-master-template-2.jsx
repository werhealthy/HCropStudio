#target photoshop
var HCROP_PAYLOAD_PATH = "/Users/francesco.cerisano/Documents/HCropStudio/workspace/master/analyze-master-template-2-payload.json";


(function () {
  var originalDialogs = app.displayDialogs;
  app.displayDialogs = DialogModes.NO;

  function readText(filePath) {
    var file = new File(filePath);
    if (!file.exists) throw new Error("File non trovato: " + filePath);
    file.open("r");
    var text = file.read();
    file.close();
    return text;
  }

  function writeText(filePath, text) {
    var file = new File(filePath);
    file.encoding = "UTF8";
    file.open("w");
    file.write(text);
    file.close();
  }

  function escapeJsonString(value) {
    var text = String(value);
    var output = '"';
    for (var i = 0; i < text.length; i++) {
      var character = text.charAt(i);
      var code = text.charCodeAt(i);
      if (character === '"') output += '\\"';
      else if (character === "\\") output += "\\\\";
      else if (character === "\b") output += "\\b";
      else if (character === "\f") output += "\\f";
      else if (character === "\n") output += "\\n";
      else if (character === "\r") output += "\\r";
      else if (character === "\t") output += "\\t";
      else if (code < 32) {
        var hex = code.toString(16);
        while (hex.length < 4) hex = "0" + hex;
        output += "\\u" + hex;
      } else {
        output += character;
      }
    }
    return output + '"';
  }

  function stringify(value) {
    if (value === null || typeof value === "undefined") return "null";
    if (typeof value === "string") return escapeJsonString(value);
    if (typeof value === "number") return isFinite(value) ? String(value) : "null";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (value instanceof Array) {
      var arrayParts = [];
      for (var i = 0; i < value.length; i++) arrayParts.push(stringify(value[i]));
      return "[" + arrayParts.join(",") + "]";
    }
    var parts = [];
    for (var key in value) {
      if (value.hasOwnProperty(key) && typeof value[key] !== "undefined") {
        parts.push(escapeJsonString(key) + ":" + stringify(value[key]));
      }
    }
    return "{" + parts.join(",") + "}";
  }

  function parseJson(text) {
    if (typeof JSON !== "undefined" && JSON.parse) return JSON.parse(text);
    return eval("(" + text + ")");
  }

  function nowIso() {
    var d = new Date();
    function pad(v) { return String(v).length < 2 ? "0" + v : String(v); }
    return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + "T" +
      pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + ":" + pad(d.getUTCSeconds()) + "Z";
  }

  function appendLog(logPath, level, message, details) {
    var file = new File(logPath);
    file.encoding = "UTF8";
    file.open("a");
    var line = { time: nowIso(), level: level, source: "photoshop-analyze-master", message: message };
    if (details) line.details = details;
    file.writeln(stringify(line));
    file.close();
  }

  function getPayloadPath() {
    if (typeof HCROP_PAYLOAD_PATH !== "undefined" && HCROP_PAYLOAD_PATH) return HCROP_PAYLOAD_PATH;
    if (typeof $.global !== "undefined" && $.global.HCROP_PAYLOAD_PATH) return $.global.HCROP_PAYLOAD_PATH;
    return null;
  }

  function isArtboard(layer) {
    if (!layer || layer.typename !== "LayerSet") return false;
    try {
      var ref = new ActionReference();
      ref.putIdentifier(charIDToTypeID("Lyr "), layer.id);
      var desc = executeActionGet(ref);
      var key = stringIDToTypeID("artboardEnabled");
      return desc.hasKey(key) && desc.getBoolean(key);
    } catch (_error) {
      return false;
    }
  }

  function getArtboardRect(layer) {
    var ref = new ActionReference();
    ref.putIdentifier(charIDToTypeID("Lyr "), layer.id);
    var desc = executeActionGet(ref);
    var artboard = desc.getObjectValue(stringIDToTypeID("artboard"));
    var rect = artboard.getObjectValue(stringIDToTypeID("artboardRect"));
    return {
      left: rect.getUnitDoubleValue(stringIDToTypeID("left")),
      top: rect.getUnitDoubleValue(stringIDToTypeID("top")),
      right: rect.getUnitDoubleValue(stringIDToTypeID("right")),
      bottom: rect.getUnitDoubleValue(stringIDToTypeID("bottom"))
    };
  }

  function collectLayersByName(container, name, result) {
    for (var i = 0; i < container.layers.length; i++) {
      var layer = container.layers[i];
      if (layer.name === name) result.push(layer);
      if (layer.typename === "LayerSet") collectLayersByName(layer, name, result);
    }
  }

  var payloadPath = getPayloadPath();
  if (!payloadPath) throw new Error("Payload path mancante.");
  var payload = parseJson(readText(payloadPath));
  var result = { ok: false, formats: [], warnings: [], errors: [] };
  var doc = null;

  try {
    var masterFile = new File(payload.masterPath);
    if (!masterFile.exists) throw new Error("PSD master non trovato: " + payload.masterPath);
    doc = app.open(masterFile);

    var seenNames = {};
    for (var i = 0; i < doc.layers.length; i++) {
      var layer = doc.layers[i];
      if (!isArtboard(layer)) continue;

      var name = String(layer.name || "").replace(/^\s+|\s+$/g, "");
      if (!name) {
        result.errors.push("È presente una artboard senza nome.");
        continue;
      }
      if (seenNames[name]) {
        result.errors.push("Nome artboard duplicato: " + name);
        continue;
      }
      seenNames[name] = true;

      var placeholders = [];
      collectLayersByName(layer, payload.placeholderName, placeholders);
      if (placeholders.length < 1) {
        result.errors.push("Artboard " + name + ": layer " + payload.placeholderName + " mancante.");
        continue;
      }
      var invalidPlaceholders = [];
      for (var placeholderIndex = 0; placeholderIndex < placeholders.length; placeholderIndex++) {
        if (placeholders[placeholderIndex].kind !== LayerKind.SMARTOBJECT) invalidPlaceholders.push(placeholderIndex + 1);
      }
      if (invalidPlaceholders.length > 0) {
        result.errors.push("Artboard " + name + ": " + payload.placeholderName + " #" + invalidPlaceholders.join(", #") + " non è uno Smart Object.");
        continue;
      }
      if (placeholders.length > 1) {
        result.warnings.push("Artboard " + name + ": trovati " + placeholders.length + " layer " + payload.placeholderName + ". Verranno sostituiti tutti.");
      }

      var rect = getArtboardRect(layer);
      var width = Math.round(rect.right - rect.left);
      var height = Math.round(rect.bottom - rect.top);
      result.formats.push({
        id: name,
        label: name,
        width: width,
        height: height,
        ratio: width + ":" + height,
        placeholderCount: placeholders.length
      });
    }

    if (result.formats.length === 0) result.errors.push("Il master non contiene artboard valide di primo livello.");
    result.ok = result.errors.length === 0;
    appendLog(payload.logPath, result.ok ? "info" : "error", "Master analyzed", {
      formatCount: result.formats.length,
      errorCount: result.errors.length
    });
    writeText(payload.resultPath, stringify(result));
  } catch (error) {
    result.fatalError = error.message;
    writeText(payload.resultPath, stringify(result));
    appendLog(payload.logPath, "error", "Master analysis failed", { error: error.message });
    throw error;
  } finally {
    try { if (doc) doc.close(SaveOptions.DONOTSAVECHANGES); } catch (_closeError) {}
    app.displayDialogs = originalDialogs;
  }
})();
