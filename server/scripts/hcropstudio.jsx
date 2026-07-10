/*
  HCropStudio Photoshop JSX
  Fast batch mode: keeps the PSD template open, replaces IMAGE_PLACEHOLDER directly,
  saves PSD/JPEG as copies, then reverts to the clean template state for the next image.
*/

#target photoshop

(function () {
  var originalDisplayDialogs = app.displayDialogs;
  var originalRulerUnits = app.preferences.rulerUnits;
  app.displayDialogs = DialogModes.NO;
  app.preferences.rulerUnits = Units.PIXELS;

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

  function nowIsoString() {
    var d = new Date();
    function pad(value) {
      value = String(value);
      return value.length < 2 ? "0" + value : value;
    }
    return d.getUTCFullYear() + "-" +
      pad(d.getUTCMonth() + 1) + "-" +
      pad(d.getUTCDate()) + "T" +
      pad(d.getUTCHours()) + ":" +
      pad(d.getUTCMinutes()) + ":" +
      pad(d.getUTCSeconds()) + "Z";
  }

  function stringify(value) {
    if (typeof JSON !== "undefined" && JSON.stringify) return JSON.stringify(value);
    if (value === null) return "null";
    if (typeof value === "string") return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (value instanceof Array) {
      var arrayParts = [];
      for (var i = 0; i < value.length; i++) arrayParts.push(stringify(value[i]));
      return "[" + arrayParts.join(",") + "]";
    }
    var props = [];
    for (var key in value) {
      if (value.hasOwnProperty(key)) props.push(stringify(key) + ":" + stringify(value[key]));
    }
    return "{" + props.join(",") + "}";
  }

  function appendLog(logPath, level, message, details) {
    var file = new File(logPath);
    file.encoding = "UTF8";
    file.open("a");
    var line = {
      time: nowIsoString(),
      level: level,
      source: "photoshop-jsx",
      message: message
    };
    if (details) line.details = details;
    file.writeln(stringify(line));
    file.close();
  }

  function parseJson(text) {
    if (typeof JSON !== "undefined" && JSON.parse) return JSON.parse(text);
    return eval("(" + text + ")");
  }

  function sanitizeBaseName(name) {
    var base = name.replace(/\.[^\.]+$/, "");
    base = base.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!base) base = "output";
    return base.substring(0, 90);
  }

  function findLayerByName(container, layerName) {
    for (var i = 0; i < container.layers.length; i++) {
      var layer = container.layers[i];
      if (layer.name === layerName) return layer;
      if (layer.typename === "LayerSet") {
        var found = findLayerByName(layer, layerName);
        if (found) return found;
      }
    }
    return null;
  }

  function unitValueToPx(value) {
    return Number(value.as("px"));
  }

  function getLayerBounds(layer) {
    var bounds = layer.bounds;
    var left = unitValueToPx(bounds[0]);
    var top = unitValueToPx(bounds[1]);
    var right = unitValueToPx(bounds[2]);
    var bottom = unitValueToPx(bounds[3]);
    return {
      left: left,
      top: top,
      right: right,
      bottom: bottom,
      width: right - left,
      height: bottom - top,
      centerX: left + ((right - left) / 2),
      centerY: top + ((bottom - top) / 2)
    };
  }

  function replaceSmartObjectContents(imagePath) {
    var desc = new ActionDescriptor();
    desc.putPath(charIDToTypeID("null"), new File(imagePath));
    executeAction(stringIDToTypeID("placedLayerReplaceContents"), desc, DialogModes.NO);
  }

  function fitActiveLayerToTargetBoundsCover(targetBounds) {
    var layer = app.activeDocument.activeLayer;
    var currentBounds = getLayerBounds(layer);

    if (currentBounds.width <= 0 || currentBounds.height <= 0) {
      throw new Error("Il contenuto sostituito non ha bounds validi. Controlla l'immagine sorgente.");
    }

    var scaleX = targetBounds.width / currentBounds.width;
    var scaleY = targetBounds.height / currentBounds.height;
    var scalePercent = Math.max(scaleX, scaleY) * 100;

    layer.resize(scalePercent, scalePercent, AnchorPosition.MIDDLECENTER);

    var resizedBounds = getLayerBounds(layer);
    var deltaX = targetBounds.centerX - resizedBounds.centerX;
    var deltaY = targetBounds.centerY - resizedBounds.centerY;
    layer.translate(deltaX, deltaY);

    var finalBounds = getLayerBounds(layer);
    return {
      scalePercent: Math.round(scalePercent * 100) / 100,
      before: {
        width: Math.round(currentBounds.width),
        height: Math.round(currentBounds.height)
      },
      target: {
        width: Math.round(targetBounds.width),
        height: Math.round(targetBounds.height)
      },
      after: {
        width: Math.round(finalBounds.width),
        height: Math.round(finalBounds.height)
      }
    };
  }

  function savePsdCopy(doc, outputPath) {
    var options = new PhotoshopSaveOptions();
    options.alphaChannels = true;
    options.annotations = true;
    options.embedColorProfile = true;
    options.layers = true;
    options.spotColors = true;
    doc.saveAs(new File(outputPath), options, true, Extension.LOWERCASE);
  }

  function saveJpegCopy(doc, outputPath) {
    var options = new JPEGSaveOptions();
    options.quality = 11;
    options.embedColorProfile = true;
    options.matte = MatteType.NONE;
    doc.saveAs(new File(outputPath), options, true, Extension.LOWERCASE);
  }

  function getPayloadPath() {
    if (typeof HCROP_PAYLOAD_PATH !== "undefined" && HCROP_PAYLOAD_PATH) return HCROP_PAYLOAD_PATH;
    if (typeof $.global !== "undefined" && $.global.HCROP_PAYLOAD_PATH) return $.global.HCROP_PAYLOAD_PATH;
    return null;
  }

  function processOne(payload, doc, baseHistoryState, targetBounds, imageItem, index) {
    var startedAt = new Date().getTime();
    var baseName = sanitizeBaseName(imageItem.originalName || ("image-" + (index + 1)));
    var psdName = baseName + ".psd";
    var jpgName = baseName + ".jpg";
    var psdPath = payload.outputDir + "/" + psdName;
    var jpgPath = payload.outputDir + "/" + jpgName;
    var phaseStartedAt;

    app.activeDocument = doc;
    doc.activeHistoryState = baseHistoryState;

    var placeholder = findLayerByName(doc, payload.placeholderName);
    if (!placeholder) throw new Error("Layer placeholder non trovato: " + payload.placeholderName);
    if (placeholder.kind !== LayerKind.SMARTOBJECT) {
      throw new Error("Il layer " + payload.placeholderName + " esiste ma non è uno Smart Object. Converti quel layer in Smart Object e riprova.");
    }

    doc.activeLayer = placeholder;

    phaseStartedAt = new Date().getTime();
    replaceSmartObjectContents(imageItem.path);
    var replaceDuration = new Date().getTime() - phaseStartedAt;

    phaseStartedAt = new Date().getTime();
    var fitDetails = fitActiveLayerToTargetBoundsCover(targetBounds);
    var fitDuration = new Date().getTime() - phaseStartedAt;

    phaseStartedAt = new Date().getTime();
    savePsdCopy(doc, psdPath);
    var psdDuration = new Date().getTime() - phaseStartedAt;

    phaseStartedAt = new Date().getTime();
    saveJpegCopy(doc, jpgPath);
    var jpgDuration = new Date().getTime() - phaseStartedAt;

    var totalDuration = new Date().getTime() - startedAt;
    appendLog(payload.logPath, "info", "Image completed with timing", {
      inputName: imageItem.originalName,
      index: index + 1,
      total: payload.images.length,
      durationMs: totalDuration,
      replaceMs: replaceDuration,
      fitMs: fitDuration,
      savePsdMs: psdDuration,
      saveJpegMs: jpgDuration,
      fit: fitDetails
    });

    return {
      inputName: imageItem.originalName,
      status: "success",
      psdName: psdName,
      jpgName: jpgName
    };
  }

  var payloadPath = getPayloadPath();
  if (!payloadPath) throw new Error("Payload path mancante. Il file run-hcropstudio.jsx non contiene il path del payload.");

  var payload = parseJson(readText(payloadPath));
  var manifest = {
    ok: true,
    placeholderName: payload.placeholderName,
    outputs: [],
    errors: []
  };
  var doc = null;
  var baseHistoryState = null;

  appendLog(payload.logPath, "info", "Photoshop JSX started", {
    imageCount: payload.images.length,
    placeholderName: payload.placeholderName,
    mode: "keep-template-open-direct-replace-save-copy"
  });

  try {
    var templateFile = new File(payload.templatePath);
    if (!templateFile.exists) throw new Error("Template PSD non trovato: " + payload.templatePath);

    var batchStartedAt = new Date().getTime();
    doc = app.open(templateFile);
    app.activeDocument = doc;

    var placeholder = findLayerByName(doc, payload.placeholderName);
    if (!placeholder) throw new Error("Layer placeholder non trovato: " + payload.placeholderName);
    if (placeholder.kind !== LayerKind.SMARTOBJECT) {
      throw new Error("Il layer " + payload.placeholderName + " esiste ma non è uno Smart Object. Converti quel layer in Smart Object e riprova.");
    }

    doc.activeLayer = placeholder;
    var targetBounds = getLayerBounds(placeholder);
    baseHistoryState = doc.activeHistoryState;

    appendLog(payload.logPath, "info", "Template opened once", {
      documentName: doc.name,
      targetBounds: {
        width: Math.round(targetBounds.width),
        height: Math.round(targetBounds.height)
      }
    });

    for (var i = 0; i < payload.images.length; i++) {
      try {
        var imageFile = new File(payload.images[i].path);
        if (!imageFile.exists) throw new Error("Immagine non trovata: " + payload.images[i].path);
        var output = processOne(payload, doc, baseHistoryState, targetBounds, payload.images[i], i);
        manifest.outputs.push(output);

        if ((i + 1) % 25 === 0) {
          appendLog(payload.logPath, "info", "Batch checkpoint", { completedImages: i + 1 });
        }
      } catch (itemError) {
        manifest.errors.push({
          inputName: payload.images[i].originalName,
          status: "error",
          error: itemError.message
        });
        appendLog(payload.logPath, "error", "Image failed", {
          inputName: payload.images[i].originalName,
          error: itemError.message
        });
        try {
          if (doc && baseHistoryState) doc.activeHistoryState = baseHistoryState;
        } catch (resetError) {
          appendLog(payload.logPath, "warn", "Could not reset template after failed image", { error: resetError.message });
        }
      }
    }

    if (manifest.outputs.length === 0) manifest.ok = false;
    writeText(payload.manifestPath, stringify(manifest));
    appendLog(payload.logPath, "info", "Photoshop JSX finished", {
      outputCount: manifest.outputs.length,
      errorCount: manifest.errors.length,
      durationMs: new Date().getTime() - batchStartedAt
    });
  } catch (fatalError) {
    manifest.ok = false;
    manifest.fatalError = fatalError.message;
    writeText(payload.manifestPath, stringify(manifest));
    appendLog(payload.logPath, "error", "Photoshop JSX fatal error", { error: fatalError.message });
    throw fatalError;
  } finally {
    try {
      if (doc) doc.close(SaveOptions.DONOTSAVECHANGES);
    } catch (closeError) {
      if (payload && payload.logPath) appendLog(payload.logPath, "warn", "Could not close template document", { error: closeError.message });
    }
    app.preferences.rulerUnits = originalRulerUnits;
    app.displayDialogs = originalDisplayDialogs;
  }
})();
