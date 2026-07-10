#target photoshop

(function () {
  var originalDialogs=app.displayDialogs;
  var originalUnits=app.preferences.rulerUnits;
  app.displayDialogs=DialogModes.NO;
  app.preferences.rulerUnits=Units.PIXELS;

  function readText(p){var f=new File(p);if(!f.exists)throw new Error("File non trovato: "+p);f.open("r");var t=f.read();f.close();return t;}
  function writeText(p,t){var f=new File(p);f.encoding="UTF8";f.open("w");f.write(t);f.close();}
  function escapeJsonString(value){var text=String(value);var output='"';for(var i=0;i<text.length;i++){var c=text.charAt(i);var code=text.charCodeAt(i);if(c==='"')output+='\\"';else if(c==="\\")output+="\\\\";else if(c==="\b")output+="\\b";else if(c==="\f")output+="\\f";else if(c==="\n")output+="\\n";else if(c==="\r")output+="\\r";else if(c==="\t")output+="\\t";else if(code<32){var hex=code.toString(16);while(hex.length<4)hex="0"+hex;output+="\\u"+hex;}else output+=c;}return output+'"';}
  function stringify(value){if(value===null||typeof value==="undefined")return"null";if(typeof value==="string")return escapeJsonString(value);if(typeof value==="number")return isFinite(value)?String(value):"null";if(typeof value==="boolean")return value?"true":"false";if(value instanceof Array){var arr=[];for(var i=0;i<value.length;i++)arr.push(stringify(value[i]));return"["+arr.join(",")+"]";}var parts=[];for(var key in value){if(value.hasOwnProperty(key)&&typeof value[key]!=="undefined")parts.push(escapeJsonString(key)+":"+stringify(value[key]));}return"{"+parts.join(",")+"}";}
  function parseJson(t){if(typeof JSON!=="undefined"&&JSON.parse)return JSON.parse(t);return eval("("+t+")");}
  function nowIso(){var d=new Date();function p(v){return String(v).length<2?"0"+v:String(v);}return d.getUTCFullYear()+"-"+p(d.getUTCMonth()+1)+"-"+p(d.getUTCDate())+"T"+p(d.getUTCHours())+":"+p(d.getUTCMinutes())+":"+p(d.getUTCSeconds())+"Z";}
  function appendLog(pathValue,level,message,details){var f=new File(pathValue);f.encoding="UTF8";f.open("a");var line={time:nowIso(),level:level,source:"photoshop-finalize",message:message};if(details)line.details=details;f.writeln(stringify(line));f.close();}
  function getPayloadPath(){if(typeof HCROP_PAYLOAD_PATH!=="undefined"&&HCROP_PAYLOAD_PATH)return HCROP_PAYLOAD_PATH;if(typeof $.global!=="undefined"&&$.global.HCROP_PAYLOAD_PATH)return $.global.HCROP_PAYLOAD_PATH;return null;}
  function sanitize(name){var b=String(name||"item").replace(/\.[^\.]+$/,"").replace(/[^a-zA-Z0-9._-]+/g,"-").replace(/^-+|-+$/g,"");return(b||"item").substring(0,90);}
  function isArtboard(layer){if(!layer||layer.typename!=="LayerSet")return false;try{var r=new ActionReference();r.putIdentifier(charIDToTypeID("Lyr "),layer.id);var d=executeActionGet(r);var k=stringIDToTypeID("artboardEnabled");return d.hasKey(k)&&d.getBoolean(k);}catch(_e){return false;}}
  function collectArtboards(doc){var out=[];for(var i=0;i<doc.layers.length;i++)if(isArtboard(doc.layers[i]))out.push(doc.layers[i]);return out;}
  function getRect(layer){var r=new ActionReference();r.putIdentifier(charIDToTypeID("Lyr "),layer.id);var d=executeActionGet(r);var a=d.getObjectValue(stringIDToTypeID("artboard"));var rect=a.getObjectValue(stringIDToTypeID("artboardRect"));return{left:rect.getUnitDoubleValue(stringIDToTypeID("left")),top:rect.getUnitDoubleValue(stringIDToTypeID("top")),right:rect.getUnitDoubleValue(stringIDToTypeID("right")),bottom:rect.getUnitDoubleValue(stringIDToTypeID("bottom"))};}
  function findOpenDocument(pathValue){var target=new File(pathValue).fsName;for(var i=0;i<app.documents.length;i++){try{if(app.documents[i].fullName.fsName===target)return app.documents[i];}catch(_e){}}return null;}
  function selectedArtboardsByOrder(doc,names){var boards=collectArtboards(doc);var map={};for(var i=0;i<boards.length;i++)map[boards[i].name]=boards[i];var selected=[];for(var n=0;n<(names||[]).length;n++)if(map[names[n]])selected.push(map[names[n]]);return selected;}

  function unlockLayerTree(layer){try{layer.allLocked=false;}catch(_e1){}try{layer.positionLocked=false;}catch(_e2){}try{layer.pixelsLocked=false;}catch(_e3){}try{layer.transparentPixelsLocked=false;}catch(_e4){}if(layer.typename==="LayerSet"){for(var i=0;i<layer.layers.length;i++)unlockLayerTree(layer.layers[i]);}}
  function selectLayerById(layerId){var reference=new ActionReference();reference.putIdentifier(charIDToTypeID("Lyr "),layerId);var descriptor=new ActionDescriptor();descriptor.putReference(charIDToTypeID("null"),reference);descriptor.putBoolean(charIDToTypeID("MkVs"),false);executeAction(charIDToTypeID("slct"),descriptor,DialogModes.NO);}
  function removeLayerStrict(layer){var name=layer.name;var id=layer.id;unlockLayerTree(layer);try{layer.remove();return{name:name,mode:"dom"};}catch(domError){try{selectLayerById(id);executeAction(charIDToTypeID("Dlt "),undefined,DialogModes.NO);return{name:name,mode:"action-manager",domError:domError.message};}catch(actionError){throw new Error("Impossibile eliminare l'artboard "+name+". DOM: "+domError.message+". Action Manager: "+actionError.message);}}}
  function keepOnlyArtboard(doc,boardName,logPath,inputName){for(var i=doc.layers.length-1;i>=0;i--){var layer=doc.layers[i];if(!isArtboard(layer))continue;var name=layer.name;if(name===boardName){try{layer.visible=true;}catch(_e){}continue;}var removed=removeLayerStrict(layer);appendLog(logPath,"info","Final artboard removed",{inputName:inputName,keptArtboard:boardName,removedArtboard:name,mode:removed.mode});}var remaining=collectArtboards(doc);if(remaining.length!==1||remaining[0].name!==boardName){var names=[];for(var r=0;r<remaining.length;r++)names.push(remaining[r].name);throw new Error("Split PSD non valido per "+boardName+". Artboard rimaste: "+names.join(", "));}return remaining[0];}

  function savePsd(doc,pathValue){var f=new File(pathValue);if(f.exists)f.remove();var o=new PhotoshopSaveOptions();o.alphaChannels=true;o.annotations=true;o.embedColorProfile=true;o.layers=true;o.spotColors=true;doc.saveAs(f,o,false,Extension.LOWERCASE);return f.length;}
  function saveJpeg(doc,pathValue,quality){var f=new File(pathValue);if(f.exists)f.remove();var o=new JPEGSaveOptions();o.quality=quality;o.embedColorProfile=true;o.matte=MatteType.NONE;doc.saveAs(f,o,true,Extension.LOWERCASE);return f.length;}
  function saveJpegUnderLimit(doc,pathValue,maxBytes){var resizeCount=0;while(resizeCount<=6){var low=1,high=12,best=0,bestSize=0;while(low<=high){var mid=Math.floor((low+high)/2);var size=saveJpeg(doc,pathValue,mid);if(size<=maxBytes){best=mid;bestSize=size;low=mid+1;}else high=mid-1;}if(best>0){bestSize=saveJpeg(doc,pathValue,best);return{quality:best,size:bestSize,resizeCount:resizeCount,width:Math.round(doc.width.as("px")),height:Math.round(doc.height.as("px"))};}var newWidth=Math.max(1,Math.round(doc.width.as("px")*0.9));var newHeight=Math.max(1,Math.round(doc.height.as("px")*0.9));doc.resizeImage(UnitValue(newWidth,"px"),UnitValue(newHeight,"px"),null,ResampleMethod.BICUBICSHARPER);resizeCount++;}throw new Error("Impossibile portare il JPEG sotto il limite di peso.");}

  function exportFormat(sourceDoc,boardName,itemDir,imageBase,maxBytes,logPath,inputName){var finalDoc=null;var started=new Date().getTime();try{finalDoc=sourceDoc.duplicate("final-"+sanitize(boardName),false);app.activeDocument=finalDoc;var targetBoard=keepOnlyArtboard(finalDoc,boardName,logPath,inputName);var formatBase=sanitize(boardName);var psdName=imageBase+"_"+formatBase+".psd";var jpgName=imageBase+"_"+formatBase+".jpg";var psdPath=itemDir.fsName+"/"+psdName;var jpgPath=itemDir.fsName+"/"+jpgName;var psdBytes=savePsd(finalDoc,psdPath);var rect=getRect(targetBoard);finalDoc.flatten();finalDoc.crop([UnitValue(rect.left,"px"),UnitValue(rect.top,"px"),UnitValue(rect.right,"px"),UnitValue(rect.bottom,"px")]);var jpegInfo=saveJpegUnderLimit(finalDoc,jpgPath,maxBytes);appendLog(logPath,"info","Format finalized",{inputName:inputName,artboard:boardName,psdPath:psdPath,psdBytes:psdBytes,jpgPath:jpgPath,jpegBytes:jpegInfo.size,durationMs:(new Date().getTime()-started)});finalDoc.close(SaveOptions.DONOTSAVECHANGES);finalDoc=null;return{formatId:boardName,formatLabel:boardName,psdName:psdName,psdRelativePath:"final/"+imageBase+"/"+psdName,psdBytes:psdBytes,jpgName:jpgName,jpgRelativePath:"final/"+imageBase+"/"+jpgName,jpegBytes:jpegInfo.size,jpegQuality:jpegInfo.quality,jpegResizeCount:jpegInfo.resizeCount,width:jpegInfo.width,height:jpegInfo.height,exportedAt:nowIso()};}finally{try{if(finalDoc)finalDoc.close(SaveOptions.DONOTSAVECHANGES);}catch(_closeError){}}}

  var payloadPath=getPayloadPath();if(!payloadPath)throw new Error("Payload path mancante.");
  var payload=parseJson(readText(payloadPath));
  var result={ok:true,items:[],errors:[]};

  try{
    for(var itemIndex=0;itemIndex<payload.items.length;itemIndex++){
      var item=payload.items[itemIndex];var sourceDoc=null;var openedByScript=false;var outputs=[];
      try{
        var workFile=new File(item.workPath);if(!workFile.exists)throw new Error("PSD non trovato: "+item.workPath);
        sourceDoc=findOpenDocument(item.workPath);
        if(sourceDoc){app.activeDocument=sourceDoc;if(sourceDoc.saved===false)throw new Error("Salva il PSD in Photoshop prima di esportare: "+item.workName);}else{sourceDoc=app.open(workFile);openedByScript=true;}
        var artboards=selectedArtboardsByOrder(sourceDoc,item.formats||[]);if(artboards.length===0)artboards=collectArtboards(sourceDoc);if(artboards.length===0)throw new Error("Il PSD non contiene artboard.");
        var imageBase=sanitize(item.inputName);var itemDir=new Folder(payload.finalDir+"/"+imageBase);if(!itemDir.exists)itemDir.create();
        for(var boardIndex=0;boardIndex<artboards.length;boardIndex++){var boardName=artboards[boardIndex].name;outputs.push(exportFormat(sourceDoc,boardName,itemDir,imageBase,payload.maxJpegBytes,payload.logPath,item.inputName));}
        if(openedByScript){sourceDoc.close(SaveOptions.DONOTSAVECHANGES);sourceDoc=null;}
        result.items.push({id:item.id,inputName:item.inputName,status:"exported",workName:item.workName,workRelativePath:item.workRelativePath,outputs:outputs});
      }catch(itemError){if(sourceDoc&&openedByScript){try{sourceDoc.close(SaveOptions.DONOTSAVECHANGES);}catch(_closeError){}}result.errors.push({id:item.id,inputName:item.inputName,status:"error",error:itemError.message});appendLog(payload.logPath,"error","Final export failed",{inputName:item.inputName,error:itemError.message});}
    }
    if(result.items.length===0)result.ok=false;
    writeText(payload.resultPath,stringify(result));
  }catch(error){result.ok=false;result.fatalError=error.message;writeText(payload.resultPath,stringify(result));appendLog(payload.logPath,"error","Finalize fatal error",{error:error.message});throw error;}
  finally{app.preferences.rulerUnits=originalUnits;app.displayDialogs=originalDialogs;}
})();
