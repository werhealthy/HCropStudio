#target photoshop

(function () {
  var originalDialogs=app.displayDialogs;
  var originalUnits=app.preferences.rulerUnits;
  app.displayDialogs=DialogModes.NO;
  app.preferences.rulerUnits=Units.PIXELS;

  function readText(p){var f=new File(p);if(!f.exists)throw new Error("File non trovato: "+p);f.open("r");var t=f.read();f.close();return t;}
  function writeText(p,t){var f=new File(p);f.encoding="UTF8";f.open("w");f.write(t);f.close();}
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

  function parseJson(t){if(typeof JSON!=="undefined"&&JSON.parse)return JSON.parse(t);return eval("("+t+")");}
  function nowIso(){var d=new Date();function p(v){return String(v).length<2?"0"+v:String(v);}return d.getUTCFullYear()+"-"+p(d.getUTCMonth()+1)+"-"+p(d.getUTCDate())+"T"+p(d.getUTCHours())+":"+p(d.getUTCMinutes())+":"+p(d.getUTCSeconds())+"Z";}
  function appendLog(pathValue,level,message,details){var f=new File(pathValue);f.encoding="UTF8";f.open("a");var line={time:nowIso(),level:level,source:"photoshop-work-previews",message:message};if(details)line.details=details;f.writeln(stringify(line));f.close();}
  function getPayloadPath(){if(typeof HCROP_PAYLOAD_PATH!=="undefined"&&HCROP_PAYLOAD_PATH)return HCROP_PAYLOAD_PATH;if(typeof $.global!=="undefined"&&$.global.HCROP_PAYLOAD_PATH)return $.global.HCROP_PAYLOAD_PATH;return null;}
  function sanitize(name){var b=String(name||"item").replace(/\.[^\.]+$/,"").replace(/[^a-zA-Z0-9._-]+/g,"-").replace(/^-+|-+$/g,"");return(b||"item").substring(0,90);}
  function isArtboard(layer){if(!layer||layer.typename!=="LayerSet")return false;try{var r=new ActionReference();r.putIdentifier(charIDToTypeID("Lyr "),layer.id);var d=executeActionGet(r);var k=stringIDToTypeID("artboardEnabled");return d.hasKey(k)&&d.getBoolean(k);}catch(_e){return false;}}
  function collectArtboards(doc){var out=[];for(var i=0;i<doc.layers.length;i++)if(isArtboard(doc.layers[i]))out.push(doc.layers[i]);return out;}
  function getRect(layer){var r=new ActionReference();r.putIdentifier(charIDToTypeID("Lyr "),layer.id);var d=executeActionGet(r);var a=d.getObjectValue(stringIDToTypeID("artboard"));var rect=a.getObjectValue(stringIDToTypeID("artboardRect"));return{left:rect.getUnitDoubleValue(stringIDToTypeID("left")),top:rect.getUnitDoubleValue(stringIDToTypeID("top")),right:rect.getUnitDoubleValue(stringIDToTypeID("right")),bottom:rect.getUnitDoubleValue(stringIDToTypeID("bottom"))};}
  function saveJpeg(doc,pathValue,quality){var f=new File(pathValue);if(f.exists)f.remove();var o=new JPEGSaveOptions();o.quality=quality;o.embedColorProfile=true;o.matte=MatteType.NONE;doc.saveAs(f,o,true,Extension.LOWERCASE);}
  function findOpenDocument(pathValue){var target=new File(pathValue).fsName;for(var i=0;i<app.documents.length;i++){try{if(app.documents[i].fullName.fsName===target)return app.documents[i];}catch(_e){}}return null;}
  function selectedArtboardsByOrder(doc,names){var boards=collectArtboards(doc);var map={};for(var i=0;i<boards.length;i++)map[boards[i].name]=boards[i];var selected=[];for(var n=0;n<(names||[]).length;n++)if(map[names[n]])selected.push(map[names[n]]);return selected;}
  function tryRemoveLayer(layer){try{layer.remove();return true;}catch(error){try{layer.visible=false;return false;}catch(_e){return false;}}}

  function renderPreview(sourceDoc,boardName,previewPath,maxDimension,logPath,inputName){
    var previewDoc=null;var started=new Date().getTime();
    try{
      var sourceBoards=collectArtboards(sourceDoc);var sourceTarget=null;
      for(var i=0;i<sourceBoards.length;i++){if(sourceBoards[i].name===boardName){sourceTarget=sourceBoards[i];break;}}
      if(!sourceTarget)throw new Error("Artboard non trovata durante la preview: "+boardName);
      var rect=getRect(sourceTarget);

      previewDoc=sourceDoc.duplicate("preview-"+sanitize(boardName),false);app.activeDocument=previewDoc;
      var previewBoards=collectArtboards(previewDoc);var previewTarget=null;
      for(var b=0;b<previewBoards.length;b++){
        var board=previewBoards[b];var isTarget=board.name===boardName;
        try{board.visible=isTarget;}catch(_visibilityError){}
        if(isTarget)previewTarget=board;
      }
      if(!previewTarget)throw new Error("Artboard duplicata non trovata: "+boardName);

      previewDoc.flatten();
      previewDoc.crop([UnitValue(rect.left,"px"),UnitValue(rect.top,"px"),UnitValue(rect.right,"px"),UnitValue(rect.bottom,"px")]);
      var width=Math.round(previewDoc.width.as("px"));var height=Math.round(previewDoc.height.as("px"));
      var expectedWidth=Math.max(1,Math.round(rect.right-rect.left));var expectedHeight=Math.max(1,Math.round(rect.bottom-rect.top));
      var longest=Math.max(width,height);var limit=Number(maxDimension||1400);
      if(longest>limit){var scale=limit/longest;var newWidth=Math.max(1,Math.round(width*scale));var newHeight=Math.max(1,Math.round(height*scale));previewDoc.resizeImage(UnitValue(newWidth,"px"),UnitValue(newHeight,"px"),null,ResampleMethod.BICUBICSHARPER);width=newWidth;height=newHeight;}
      saveJpeg(previewDoc,previewPath,8);
      appendLog(logPath,"info","Artboard preview refreshed",{inputName:inputName,artboard:boardName,sourceRect:rect,expectedWidth:expectedWidth,expectedHeight:expectedHeight,outputWidth:width,outputHeight:height,durationMs:(new Date().getTime()-started),previewPath:previewPath});
      previewDoc.close(SaveOptions.DONOTSAVECHANGES);previewDoc=null;
      return{width:width,height:height};
    }finally{try{if(previewDoc)previewDoc.close(SaveOptions.DONOTSAVECHANGES);}catch(_closePreviewDocError){}}
  }


  var payloadPath=getPayloadPath();if(!payloadPath)throw new Error("Payload path mancante.");
  var payload=parseJson(readText(payloadPath));
  var result={ok:true,items:[],errors:[]};

  try{
    for(var itemIndex=0;itemIndex<payload.items.length;itemIndex++){
      var item=payload.items[itemIndex];var sourceDoc=null;var openedByScript=false;
      try{
        var workFile=new File(item.workPath);if(!workFile.exists)throw new Error("PSD di lavorazione non trovato: "+item.workPath);
        sourceDoc=findOpenDocument(item.workPath);
        if(!sourceDoc){sourceDoc=app.open(workFile);openedByScript=true;}else{app.activeDocument=sourceDoc;}
        var artboards=selectedArtboardsByOrder(sourceDoc,item.formats||[]);if(artboards.length===0)artboards=collectArtboards(sourceDoc);if(artboards.length===0)throw new Error("Il PSD non contiene artboard.");
        var imageBase=sanitize(item.inputName);var previewFolder=new Folder(payload.previewDir+"/"+imageBase);if(!previewFolder.exists)previewFolder.create();
        var previews=[];var updatedAt=nowIso();
        for(var boardIndex=0;boardIndex<artboards.length;boardIndex++){
          var boardName=artboards[boardIndex].name;var formatBase=sanitize(boardName);var jpgName=formatBase+".jpg";var jpgPath=previewFolder.fsName+"/"+jpgName;
          var info=renderPreview(sourceDoc,boardName,jpgPath,payload.previewMaxDimension,payload.logPath,item.inputName);
          previews.push({formatId:boardName,formatLabel:boardName,jpgName:jpgName,jpgRelativePath:"previews/"+imageBase+"/"+jpgName,width:info.width,height:info.height,updatedAt:updatedAt});
          appendLog(payload.logPath,"info","Artboard preview refreshed",{inputName:item.inputName,artboard:boardName,width:info.width,height:info.height,previewPath:jpgPath});
        }
        if(openedByScript){sourceDoc.close(SaveOptions.DONOTSAVECHANGES);sourceDoc=null;}
        result.items.push({id:item.id,inputName:item.inputName,workRelativePath:item.workRelativePath,previews:previews,previewUpdatedAt:updatedAt});
        appendLog(payload.logPath,"info","Work previews updated",{inputName:item.inputName,previewCount:previews.length});
      }catch(itemError){
        if(sourceDoc&&openedByScript){try{sourceDoc.close(SaveOptions.DONOTSAVECHANGES);}catch(_closeError){}}
        result.errors.push({id:item.id,inputName:item.inputName,error:itemError.message});
        appendLog(payload.logPath,"error","Work previews failed",{inputName:item.inputName,error:itemError.message});
      }
    }
    if(result.items.length===0)result.ok=false;
    writeText(payload.resultPath,stringify(result));
  }catch(error){result.ok=false;result.fatalError=error.message;writeText(payload.resultPath,stringify(result));appendLog(payload.logPath,"error","Work previews fatal error",{error:error.message});throw error;}
  finally{app.preferences.rulerUnits=originalUnits;app.displayDialogs=originalDialogs;}
})();
