# HCropStudio

HCropStudio è una piccola app locale per macOS che sostituisce una serie di immagini dentro un template PSD e salva, per ogni immagine, un nuovo PSD e una preview JPEG.

## Cosa fa

1. Mostra i template PSD presenti in `workspace/templates`.
2. Permette di caricare un nuovo PSD.
3. Permette di caricare più immagini.
4. Apre Photoshop tramite AppleScript.
5. Cerca il layer `IMAGE_PLACEHOLDER`.
6. Sostituisce quel layer con ogni immagine caricata.
7. Salva gli output in `workspace/runs/<run>/`.

## Requisiti

- macOS.
- Node.js 20 o superiore.
- Adobe Photoshop installato.
- Un template PSD/PSB con un layer chiamato esattamente `IMAGE_PLACEHOLDER`.
- Il layer `IMAGE_PLACEHOLDER` deve essere uno Smart Object.

## Perché il placeholder deve essere Smart Object

Photoshop consente di sostituire in modo affidabile il contenuto di un layer mantenendo trasformazioni, posizione e maschere quando quel layer è uno Smart Object. Se il placeholder è un normale layer raster, HCropStudio si ferma e scrive nel log l'errore preciso.

## Avvio rapido

Da Terminale:

```bash
cd /percorso/dove/hai/estratto/HCropStudio
./start-hcropstudio.command
```

Al primo avvio vengono installate le dipendenze con `npm install`. Poi viene creata la build e si apre il browser su `http://127.0.0.1:4177`.

## Collegamento con Automator

1. Apri Automator.
2. Crea una nuova `Applicazione`.
3. Aggiungi l'azione `Esegui script shell`.
4. Incolla:

```bash
cd "$HOME/Desktop/HCropStudio"
./start-hcropstudio.command
```

5. Cambia il percorso se hai estratto HCropStudio in un'altra cartella.
6. Salva l'app Automator sul Desktop.

## Se Photoshop ha un nome diverso

Apri `start-hcropstudio.command` e modifica questa riga:

```bash
export PHOTOSHOP_APP="${PHOTOSHOP_APP:-Adobe Photoshop 2026}"
```

Esempi:

```bash
export PHOTOSHOP_APP="${PHOTOSHOP_APP:-Adobe Photoshop 2025}"
```

oppure:

```bash
export PHOTOSHOP_APP="${PHOTOSHOP_APP:-Adobe Photoshop 2024}"
```

## Dove sono i file generati

Ogni run crea una cartella qui:

```text
workspace/runs/run-AAAA-MM-GG.../
```

Dentro trovi:

- i PSD esportati;
- i JPEG esportati;
- `hcropstudio.log`, il log leggibile per debugging;
- `manifest.json`, il riepilogo tecnico della run;
- `payload.json`, i dati inviati allo script Photoshop.

## Errori più probabili

### `Layer placeholder non trovato: IMAGE_PLACEHOLDER`

Nel PSD non esiste un layer con quel nome esatto. Controlla maiuscole, minuscole e spazi.

### `Il layer IMAGE_PLACEHOLDER esiste ma non è uno Smart Object`

Il layer c'è, ma non è convertito in Smart Object. In Photoshop: click destro sul layer > `Convert to Smart Object`.

### `Photoshop non ha completato la run`

Possibili cause:

- Photoshop non è installato;
- il nome app in `PHOTOSHOP_APP` non corrisponde;
- macOS ha bloccato il controllo via AppleScript;
- Photoshop ha mostrato un dialogo inatteso.

Apri il file `workspace/runs/<run>/hcropstudio.log` e mandamelo se vuoi fare debug.

## Comandi utili

Sviluppo con UI Vite + server:

```bash
npm run dev
```

Build manuale:

```bash
npm run build
```

Avvio server dopo build:

```bash
npm run start
```
