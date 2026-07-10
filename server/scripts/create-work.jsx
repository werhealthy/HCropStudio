#target photoshop

(function () {
  var originalDialogs = app.displayDialogs;
  var originalUnits = app.preferences.rulerUnits;
  app.displayDialogs = DialogModes.NO;
  app.preferences.rulerUnits = Units.PIXELS;

  function readText(filePath) { var f = new File(filePath); if (!f.exists) throw new Error("File non trovato: " + filePath); f.open("r"); var t = f.read(); f.close(); return t; }
  function writeText(filePath, text) { var f = new File(filePath); f.encoding = "UTF8"; f.open("w"); f.write(text); f.close(); }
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

  function parseJson(text) { if (typeof JSON !== "undefined" && JSON.parse) return JSON.parse(text); return eval("(" + text + ")"); }
  function nowIso() { var d = new Date(); function p(v) { return String(v).length < 2 ? "0" + v : String(v); } return d.getUTCFullYear() + "-" + p(d.getUTCMonth()+1) + "-" + p(d.getUTCDate()) + "T" + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":" + p(d.getUTCSeconds()) + "Z"; }
  function appendLog(logPath, level, message, details) { var f = new File(logPath); f.encoding = "UTF8"; f.open("a"); var line = {time:nowIso(),level:level,source:"photoshop-create-work",message:message}; if(details) line.details=details; f.writeln(stringify(line)); f.close(); }
  function getPayloadPath() { if (typeof HCROP_PAYLOAD_PATH !== "undefined" && HCROP_PAYLOAD_PATH) return HCROP_PAYLOAD_PATH; if (typeof $.global !== "undefined" && $.global.HCROP_PAYLOAD_PATH) return $.global.HCROP_PAYLOAD_PATH; return null; }
  function sanitize(name) { var b=String(name||"image").replace(/\.[^\.]+$/,"").replace(/[^a-zA-Z0-9._-]+/g,"-").replace(/^-+|-+$/g,""); return (b||"image").substring(0,90); }
  function isArtboard(layer) { if (!layer || layer.typename !== "LayerSet") return false; try { var r=new ActionReference(); r.putIdentifier(charIDToTypeID("Lyr "),layer.id); var d=executeActionGet(r); var k=stringIDToTypeID("artboardEnabled"); return d.hasKey(k)&&d.getBoolean(k); } catch(_e){ return false; } }
  function collectArtboards(doc) { var out=[]; for(var i=0;i<doc.layers.length;i++) if(isArtboard(doc.layers[i])) out.push(doc.layers[i]); return out; }
  function collectLayersByName(container,name,result) { for(var i=0;i<container.layers.length;i++){ var l=container.layers[i]; if(l.name===name) result.push(l); if(l.typename==="LayerSet") collectLayersByName(l,name,result); } }
  function px(v){ return Number(v.as("px")); }
  function bounds(layer){ var b=layer.bounds; var left=px(b[0]),top=px(b[1]),right=px(b[2]),bottom=px(b[3]); return {left:left,top:top,right:right,bottom:bottom,width:right-left,height:bottom-top,centerX:(left+right)/2,centerY:(top+bottom)/2}; }
  function replaceContents(pathValue){ var d=new ActionDescriptor(); d.putPath(charIDToTypeID("null"),new File(pathValue)); executeAction(stringIDToTypeID("placedLayerReplaceContents"),d,DialogModes.NO); }
  function fitCover(layer,target){ var current=bounds(layer); if(current.width<=0||current.height<=0) throw new Error("Bounds non validi dopo la sostituzione."); var scale=Math.max(target.width/current.width,target.height/current.height)*100; layer.resize(scale,scale,AnchorPosition.MIDDLECENTER); var resized=bounds(layer); layer.translate(target.centerX-resized.centerX,target.centerY-resized.centerY); }
  function savePsd(doc,pathValue){ var f=new File(pathValue); if(f.exists) f.remove(); var o=new PhotoshopSaveOptions(); o.alphaChannels=true; o.annotations=true; o.embedColorProfile=true; o.layers=true; o.spotColors=true; doc.saveAs(f,o,false,Extension.LOWERCASE); }
  function getRect(layer){ var r=new ActionReference(); r.putIdentifier(charIDToTypeID("Lyr "),layer.id); var d=executeActionGet(r); var a=d.getObjectValue(stringIDToTypeID("artboard")); var rect=a.getObjectValue(stringIDToTypeID("artboardRect")); return {left:rect.getUnitDoubleValue(stringIDToTypeID("left")),top:rect.getUnitDoubleValue(stringIDToTypeID("top")),right:rect.getUnitDoubleValue(stringIDToTypeID("right")),bottom:rect.getUnitDoubleValue(stringIDToTypeID("bottom"))}; }
  function saveJpeg(doc,pathValue,quality){ var f=new File(pathValue); if(f.exists) f.remove(); var o=new JPEGSaveOptions(); o.quality=quality; o.embedColorProfile=true; o.matte=MatteType.NONE; doc.saveAs(f,o,true,Extension.LOWERCASE); }
  function selectedMap(names){ var m={}; for(var i=0;i<names.length;i++) m[names[i]]=true; return m; }
  function selectedArtboardsByOrder(doc,names){
    var map={};
    var boards=collectArtboards(doc);
    for(var i=0;i<boards.length;i++) map[boards[i].name]=boards[i];
    var selected=[];
    for(var n=0;n<names.length;n++) if(map[names[n]]) selected.push(map[names[n]]);
    return selected;
  }
  function unlockLayerTree(layer){
    try{ layer.allLocked=false; }catch(_e1){}
    try{ layer.positionLocked=false; }catch(_e2){}
    try{ layer.pixelsLocked=false; }catch(_e3){}
    try{ layer.transparentPixelsLocked=false; }catch(_e4){}
    if(layer.typename==="LayerSet"){
      for(var i=0;i<layer.layers.length;i++) unlockLayerTree(layer.layers[i]);
    }
  }
  function selectLayerById(layerId){
    var reference=new ActionReference();
    reference.putIdentifier(charIDToTypeID("Lyr "),layerId);
    var descriptor=new ActionDescriptor();
    descriptor.putReference(charIDToTypeID("null"),reference);
    descriptor.putBoolean(charIDToTypeID("MkVs"),false);
    executeAction(charIDToTypeID("slct"),descriptor,DialogModes.NO);
  }
  function removeLayerStrict(layer){
    var layerName=layer.name;
    var layerId=layer.id;
    unlockLayerTree(layer);
    try{
      layer.remove();
      return {name:layerName,status:"removed",mode:"dom"};
    }catch(domError){
      try{
        selectLayerById(layerId);
        executeAction(charIDToTypeID("Dlt "),undefined,DialogModes.NO);
        return {name:layerName,status:"removed",mode:"action-manager",domError:domError.message};
      }catch(actionError){
        throw new Error("Impossibile eliminare l'artboard "+layerName+". DOM: "+domError.message+". Action Manager: "+actionError.message);
      }
    }
  }
  function pruneWorkDocArtboards(doc, keep, logPath, inputName){
    var results=[];
    for(var i=doc.layers.length-1;i>=0;i--){
      var layer=doc.layers[i];
      if(!isArtboard(layer)) continue;
      var layerName=layer.name;
      if(keep[layerName]){
        try{layer.visible=true;}catch(_visibleError){}
        results.push({name:layerName,status:"kept"});
      }else{
        var removed=removeLayerStrict(layer);
        results.push(removed);
        appendLog(logPath,"info","Artboard removed",{inputName:inputName,artboard:layerName,mode:removed.mode});
      }
    }
    var remaining=collectArtboards(doc);
    for(var r=0;r<remaining.length;r++){
      if(!keep[remaining[r].name]) throw new Error("L'artboard non selezionata è ancora presente: "+remaining[r].name);
    }
    return results;
  }
  function isolateArtboardDocument(sourceDoc, boardName){
    var exportDoc = null;
    try{
      var target = null;
      var boards = collectArtboards(sourceDoc);
      for(var i=0;i<boards.length;i++){
        if(boards[i].name===boardName){ target=boards[i]; break; }
      }
      if(!target) throw new Error("Artboard non trovata durante l'isolamento: "+boardName);

      var rect = getRect(target);
      var width = Math.max(1, Math.round(rect.right - rect.left));
      var height = Math.max(1, Math.round(rect.bottom - rect.top));
      exportDoc = app.documents.add(
        UnitValue(width,"px"),
        UnitValue(height,"px"),
        sourceDoc.resolution,
        "preview-"+sanitize(boardName),
        NewDocumentMode.RGB,
        DocumentFill.WHITE
      );

      app.activeDocument = sourceDoc;
      target.duplicate(exportDoc, ElementPlacement.PLACEATBEGINNING);
      app.activeDocument = exportDoc;
      var copied = exportDoc.layers[0];
      copied.translate(-rect.left, -rect.top);
      return exportDoc;
    }catch(error){
      if(exportDoc){ try{ exportDoc.close(SaveOptions.DONOTSAVECHANGES); }catch(_closeError){} }
      throw error;
    }
  }

  function renderArtboardPreview(sourceDoc,boardName,previewPath,maxDimension,logPath,inputName){
    var previewDoc=null;
    var started=new Date().getTime();
    try{
      var sourceBoards=collectArtboards(sourceDoc);var sourceTarget=null;
      for(var i=0;i<sourceBoards.length;i++){if(sourceBoards[i].name===boardName){sourceTarget=sourceBoards[i];break;}}
      if(!sourceTarget)throw new Error("Artboard non trovata durante la preview: "+boardName);
      var rect=getRect(sourceTarget);

      previewDoc=sourceDoc.duplicate("preview-"+sanitize(boardName),false);
      app.activeDocument=previewDoc;
      var previewBoards=collectArtboards(previewDoc);var previewTarget=null;
      for(var b=0;b<previewBoards.length;b++){
        var board=previewBoards[b];
        var isTarget=board.name===boardName;
        try{board.visible=isTarget;}catch(_visibilityError){}
        if(isTarget)previewTarget=board;
      }
      if(!previewTarget)throw new Error("Artboard duplicata non trovata: "+boardName);

      previewDoc.flatten();
      previewDoc.crop([UnitValue(rect.left,"px"),UnitValue(rect.top,"px"),UnitValue(rect.right,"px"),UnitValue(rect.bottom,"px")]);

      var width=Math.round(previewDoc.width.as("px"));var height=Math.round(previewDoc.height.as("px"));
      var expectedWidth=Math.max(1,Math.round(rect.right-rect.left));var expectedHeight=Math.max(1,Math.round(rect.bottom-rect.top));
      var longest=Math.max(width,height);var limit=Number(maxDimension||1400);
      if(longest>limit){var scale=limit/longest;width=Math.max(1,Math.round(width*scale));height=Math.max(1,Math.round(height*scale));previewDoc.resizeImage(UnitValue(width,"px"),UnitValue(height,"px"),null,ResampleMethod.BICUBICSHARPER);}
      saveJpeg(previewDoc,previewPath,8);
      appendLog(logPath,"info","Artboard preview rendered",{inputName:inputName,artboard:boardName,sourceRect:rect,expectedWidth:expectedWidth,expectedHeight:expectedHeight,outputWidth:width,outputHeight:height,durationMs:(new Date().getTime()-started),previewPath:previewPath});
      previewDoc.close(SaveOptions.DONOTSAVECHANGES);previewDoc=null;
      return{width:width,height:height};
    }finally{try{if(previewDoc)previewDoc.close(SaveOptions.DONOTSAVECHANGES);}catch(_closePreviewDocError){}}
  }


  var payloadPath=getPayloadPath(); if(!payloadPath) throw new Error("Payload path mancante.");
  var payload=parseJson(readText(payloadPath));
  var result={ok:true,items:[],errors:[]};
  var masterDoc=null;

  try {
    var masterFile=new File(payload.masterPath); if(!masterFile.exists) throw new Error("PSD master non trovato: "+payload.masterPath);
    masterDoc=app.open(masterFile);

    for(var imageIndex=0;imageIndex<payload.images.length;imageIndex++){
      var item=payload.images[imageIndex];
      var workDoc=null;
      try {
        if(!item.formats||item.formats.length===0) throw new Error("Nessun formato selezionato.");
        var imageFile=new File(item.path); if(!imageFile.exists) throw new Error("Immagine non trovata: "+item.path);
        var base=sanitize(item.originalName);
        var workName=base+"_work.psd";
        var workPath=payload.workDir+"/"+workName;
        workDoc=masterDoc.duplicate(base+"_work",false);
        app.activeDocument=workDoc;

        var keep=selectedMap(item.formats);
        var artboards=selectedArtboardsByOrder(workDoc,item.formats);
        if(artboards.length!==item.formats.length){
          throw new Error("Il master non contiene tutti i formati selezionati. Attesi "+item.formats.length+", trovati "+artboards.length+".");
        }

        for(var boardIndex=0;boardIndex<artboards.length;boardIndex++){
          var artboard=artboards[boardIndex];
          var placeholders=[];
          collectLayersByName(artboard,payload.placeholderName,placeholders);
          if(placeholders.length===0) throw new Error("Artboard "+artboard.name+": layer "+payload.placeholderName+" mancante.");
          for(var placeholderIndex=0;placeholderIndex<placeholders.length;placeholderIndex++){
            var placeholder=placeholders[placeholderIndex];
            if(placeholder.kind!==LayerKind.SMARTOBJECT) throw new Error("Artboard "+artboard.name+": "+payload.placeholderName+" #"+(placeholderIndex+1)+" non è uno Smart Object.");
            var target=bounds(placeholder);
            workDoc.activeLayer=placeholder;
            replaceContents(item.path);
            fitCover(workDoc.activeLayer,target);
            appendLog(payload.logPath,"info","Placeholder replaced",{inputName:item.originalName,artboard:artboard.name,placeholderIndex:placeholderIndex+1,placeholderCount:placeholders.length});
          }
        }

        var pruneResults=pruneWorkDocArtboards(workDoc,keep,payload.logPath,item.originalName);
        artboards=selectedArtboardsByOrder(workDoc,item.formats);
        if(artboards.length!==item.formats.length){
          throw new Error("Il PSD di lavorazione non contiene più tutti i formati selezionati dopo la pulizia.");
        }

        savePsd(workDoc,workPath);
        var savedWorkFile=new File(workPath);
        if(!savedWorkFile.exists) throw new Error("Photoshop non ha salvato il PSD di lavorazione: "+workName);

        var previewFolder=new Folder(payload.previewDir+"/"+base);if(!previewFolder.exists)previewFolder.create();
        var previews=[];var previewErrors=[];var previewUpdatedAt=nowIso();
        for(var previewIndex=0;previewIndex<item.formats.length;previewIndex++){
          var boardName=item.formats[previewIndex];
          try{
            var formatBase=sanitize(boardName);var previewName=formatBase+".jpg";var previewPath=previewFolder.fsName+"/"+previewName;
            var previewInfo=renderArtboardPreview(workDoc,boardName,previewPath,payload.previewMaxDimension,payload.logPath,item.originalName);
            previews.push({formatId:boardName,formatLabel:boardName,jpgName:previewName,jpgRelativePath:"previews/"+base+"/"+previewName,width:previewInfo.width,height:previewInfo.height,updatedAt:previewUpdatedAt});
            appendLog(payload.logPath,"info","Artboard preview created",{inputName:item.originalName,artboard:boardName,width:previewInfo.width,height:previewInfo.height,previewPath:previewPath});
          }catch(previewError){
            previewErrors.push({formatId:boardName,error:previewError.message});
            appendLog(payload.logPath,"warn","Initial preview failed",{inputName:item.originalName,artboard:boardName,error:previewError.message});
          }
        }
        workDoc.close(SaveOptions.DONOTSAVECHANGES);
        workDoc=null;
        result.items.push({id:item.id,inputName:item.originalName,status:"ready",formats:item.formats,workName:workName,workRelativePath:"work/"+workName,previews:previews,previewUpdatedAt:previewUpdatedAt,previewErrors:previewErrors,artboardPrune:pruneResults});
        appendLog(payload.logPath,"info","Work PSD created",{inputName:item.originalName,formatCount:item.formats.length,workName:workName,previewCount:previews.length,previewErrorCount:previewErrors.length,artboardPrune:pruneResults});
      } catch(itemError){
        try{ if(workDoc) workDoc.close(SaveOptions.DONOTSAVECHANGES); }catch(_closeError){}
        result.errors.push({id:item.id,inputName:item.originalName,status:"error",error:itemError.message});
        appendLog(payload.logPath,"error","Work PSD failed",{inputName:item.originalName,error:itemError.message});
      }
    }

    if(result.items.length===0) result.ok=false;
    writeText(payload.resultPath,stringify(result));
  } catch(error){
    result.ok=false; result.fatalError=error.message; writeText(payload.resultPath,stringify(result)); appendLog(payload.logPath,"error","Create work fatal error",{error:error.message}); throw error;
  } finally {
    try{ if(masterDoc) masterDoc.close(SaveOptions.DONOTSAVECHANGES); }catch(_e){}
    app.preferences.rulerUnits=originalUnits;
    app.displayDialogs=originalDialogs;
  }
})();
