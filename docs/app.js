import { phrasesOf, RATE } from './speech.js';
import { Player, recordingWav } from './player.js?v=pocket';
import { cachedFile } from './model-files.js';

const $ = (id) => document.getElementById(id);
const show = (element, on = true) => { element.hidden = !on; };

// What to read aloud: about 5 to 8 seconds of speech, which suits the model best.
const LANGUAGES = {
  en: { name: 'English', scripts: [
    'The morning train was late again, so I bought a coffee, sat by the window and watched the rain.',
    'My neighbour grows tomatoes on her balcony, and every August she leaves a bag of them at our door.',
    'We took the wrong road out of town, but it led us to the best little bakery I have ever found.'],
    text: "Wait, did you hear that? I thought it was the rain. Then, just for a second, the whole room went quiet." },
  fr: { name: 'Français', scripts: ["Le train du matin était encore en retard, alors j'ai pris un café et j'ai regardé la pluie tomber."],
    text: "Bonjour ! J'ai enregistré une seule phrase, et mon téléphone peut maintenant tout lire avec ma voix." },
  de: { name: 'Deutsch', scripts: ['Der Zug am Morgen kam wieder zu spät, also holte ich mir einen Kaffee und schaute in den Regen.'],
    text: 'Hallo! Ich habe nur einen Satz aufgenommen, und jetzt liest mein Handy alles mit meiner Stimme vor.' },
  es: { name: 'Español', scripts: ['El tren de la mañana llegó tarde otra vez, así que compré un café y me senté a mirar la lluvia.'],
    text: '¡Hola! Grabé una sola frase y ahora mi teléfono puede leer cualquier texto con mi voz.' },
  it: { name: 'Italiano', scripts: ['Il treno del mattino era di nuovo in ritardo, così ho preso un caffè e ho guardato la pioggia.'],
    text: 'Ciao! Ho registrato una sola frase e adesso il mio telefono legge qualsiasi testo con la mia voce.' },
  pt: { name: 'Português', scripts: ['O trem da manhã atrasou de novo, então comprei um café e fiquei olhando a chuva pela janela.'],
    text: 'Olá! Gravei uma única frase e agora meu telefone consegue ler qualquer texto com a minha voz.' },
  ko: { name: '한국어', scripts: ['아침 기차가 또 늦어서 커피를 한 잔 사 들고 창가에 앉아 비가 내리는 모습을 바라보았습니다.'],
    text: '안녕하세요! 문장 하나만 녹음했는데, 이제 제 휴대폰이 제 목소리로 글을 읽어 줍니다.' },
};
const MODELS = {
  neutts: {
    languages: ['en', 'fr', 'de', 'es', 'it', 'pt', 'ko'],
    name: 'NeuTTS Mini 1', worker: 'engine-worker.js', shelf: 'my-voice', downloaded: 'downloaded',
    note: 'Seven languages and word highlighting. The 128 MB model includes voice cloning.',
    voices: {
      amelia: { name: 'Amelia', language: 'en', transcript: 'It is part of the National Underground Railroad Network' },
      oscar: { name: 'Oscar', language: 'en', transcript: 'Bitcoin mining can be done with graphics cards' },
    },
  },
  pocket: {
    languages: ['en'],
    name: 'Kyutai Pocket TTS', worker: 'pocket-worker.js', shelf: 'my-voice-pocket-en-v1', downloaded: 'downloaded-pocket-en-v1',
    note: 'English with three built-in voices and adjustable variation. About 193 MB to speak, plus 39 MB to clone a voice. No transcript needed.',
    voices: { anna: { name: 'Anna' }, michael: { name: 'Michael' }, alba: { name: 'Alba' } },
  },
};
let model, training = false, loaded = false;
const pocket = () => model === MODELS.pocket;
function pref(key) { try { return localStorage.getItem(key); } catch { return null; } }
function remember(key, value) { try { localStorage.setItem(key, value); } catch { /* private window */ } }
const LONGEST = 15, SHORTEST = 3;   // seconds of recording

function problem(message) {
  $('problem').textContent = message;
  show($('problem'), !!message);
  if (message) $('problem').scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// ---- the engine, in its Worker ----

let worker, asked = 0, ready = null;
const replies = new Map(), listeners = {};

function ask(type, args = {}, transfer = []) {
  const id = ++asked;
  worker.postMessage({ type, id, ...args }, transfer);
  return new Promise((resolve, reject) => replies.set(id, { resolve, reject }));
}

function releaseWorker() {
  if (worker) {
    worker.onmessage = worker.onerror = null;
    worker.terminate();
    worker = null;
  }
  for (const { reject } of replies.values()) reject(new DOMException('Model switched', 'AbortError'));
  replies.clear();
  ready = inUse = null;
  loaded = false;
  show($('loading'), false);
  show($('model-ready'), false);
  show($('download'));
  controls();
}

function startWorker() {
  worker = new Worker(model.worker, { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.type !== 'reply') return listeners[data.type]?.(data);
    const { resolve, reject } = replies.get(data.id);
    replies.delete(data.id);
    if (data.error) reject(new Error(data.error)); else resolve(data.result);
  };
  worker.onerror = (event) => {
    event.preventDefault?.();
    const error = new Error(`${model.name} stopped. ${event.message || 'Check your connection or free some memory and try again.'}`);
    replies.forEach(({ reject }) => reject(error));
    replies.clear();
    stopSpeaking();
    releaseWorker();
    problem(error.message);
  };
}

// More threads than fast cores make phones slower, not faster.
const threads = Math.max(1, Math.min(4, Math.ceil((navigator.hardwareConcurrency || 4) / 2)));
const megabytes = (n) => `${Math.round(n / 1e6)} MB`;

listeners.progress = ({ loaded, total }) => {
  $('bar').value = loaded / total;
  $('loaded').textContent = `${megabytes(loaded)} of ${megabytes(total)}`;
  if ($('listen').className === 'now') $('listen').textContent = `Loading the voice encoder · ${$('loaded').textContent}`;
};
listeners.starting = () => {
  $('bar').removeAttribute('value');
  $('loaded').textContent = 'Starting the model…';
  $('listen').textContent = 'Learn the voice from your recording';
};

function getModel() {
  if (ready) return ready;
  const selected = model;
  return ready = Promise.resolve().then(async () => {
    if (model !== selected) return;
    problem('');
    show($('download'), false);
    show($('loading'));
    $('bar').value = 0;
    $('loaded').textContent = `Loading ${model.name}…`;
    try {
      if (!worker) startWorker();
      await ask('load', { threads });
      loaded = true;
      remember(model.downloaded, '1');
      navigator.storage?.persist?.().catch(() => {});
      show($('loading'), false);
      $('model-ready').textContent = `${model.name} is ready on this device.`;
      show($('model-ready'));
      controls();
    } catch (error) {
      if (error.name !== 'AbortError' && selected === model) {
        releaseWorker();
        problem(error.message);
      }
      throw error;
    }
  });
}
$('download').onclick = () => getModel().catch(() => {});

// ---- recording ----

let take = null, recording = null, script = 0;
function controls() {
  const blocked = !pocket() && !window.crossOriginIsolated;
  $('model').disabled = training || !!recording;
  $('mic').disabled = training;
  for (const id of ['pick', 'own', 'other', 'language', 'consent', 'transcript', 'forget']) {
    $(id).disabled = training || !!recording;
  }
  $('language').disabled ||= pocket();
  $('download').disabled = blocked;
  $('train').disabled = blocked || training || !take || !$('consent').checked;
  $('say').disabled = !loaded || training || !!recording;
  $('text').readOnly = $('open-text').disabled = !!now;
  for (const id of ['voice', 'speed', 'speech-language', 'variation']) $(id).disabled = training || !!now;
}
const context = (resume = true) => {
  const c = context.it ??= new AudioContext();
  if (resume && c.state !== 'running') c.resume();
  return c;
};
// iPhones mute web audio with the ring switch unless the page says it is playing media.
const session = (type) => { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* not there */ } };

function drawWave(levels, live) {
  const canvas = $('wave'), ratio = devicePixelRatio || 1, width = canvas.clientWidth, height = 64;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const g = canvas.getContext('2d'), style = getComputedStyle(document.documentElement);
  g.scale(ratio, ratio);
  const bars = Math.floor(width / 5);
  g.fillStyle = style.getPropertyValue('--line');
  g.fillRect(0, height / 2 - 0.5, width, 1);
  if (!levels.length) return;
  const picked = live ? levels.slice(-bars) : Array.from({ length: bars }, (_, i) => {
    const from = Math.floor(i * levels.length / bars), to = Math.max(from + 1, Math.floor((i + 1) * levels.length / bars));
    return Math.max(...levels.slice(from, to));
  });
  g.fillStyle = style.getPropertyValue(live ? '--red' : '--wave');
  picked.forEach((level, i) => {
    const h = Math.max(2, Math.min(1, Math.sqrt(level) * 1.25) * height);
    g.fillRect(i * 5, (height - h) / 2, 3, h);
  });
}

const peak = (pcm) => { let p = 0; for (const v of pcm) p = Math.max(p, Math.abs(v)); return p; };

function setTake(samples, rate) {
  take = null;
  $('consent').checked = false;
  show($('take'), false);
  const seconds = samples.length / rate, size = Math.ceil(rate / 50), levels = [];
  for (let i = 0; i < samples.length; i += size) levels.push(peak(samples.subarray(i, i + size)));
  drawWave(levels, false);
  $('clock').textContent = `${seconds.toFixed(1)} s`;
  if (seconds < SHORTEST) return problem('That was too short. Read the whole sentence aloud, then stop the recording.');
  if (peak(samples) < 0.02) return problem('That was almost silent. Check that the right microphone is on, move closer and try again.');
  take = { samples, rate, language: $('language').value };
  modelNote();
  URL.revokeObjectURL($('review').src);
  $('review').src = URL.createObjectURL(recordingWav(samples, rate));
  show($('take'));
  show($('trained'), false);
  show($('stages'), false);
  controls();
}

async function startRecording() {
  problem('');
  stopSpeaking();
  $('review').pause();
  session('play-and-record');
  let stream;
  try {
    // The phone's own clean-up changes how a voice sounds, so ask for the plain microphone.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 } });
  } catch (error) {
    session('playback');
    return problem(error.name === 'NotAllowedError'
      ? 'The microphone is blocked. Allow it for this site in your browser settings, or upload a recording instead.'
      : 'No microphone was found. You can upload a recording instead.');
  }
  const c = context();
  await (startRecording.module ??= c.audioWorklet.addModule('recorder.js'));
  const source = c.createMediaStreamSource(stream), node = new AudioWorkletNode(c, 'recorder', { numberOfOutputs: 0 });
  const pieces = [], levels = [];
  let samples = 0, loudest = 0, since = 0;
  recording = { stop() {
    recording = null;
    source.disconnect();
    node.port.onmessage = null;
    stream.getTracks().forEach((t) => t.stop());
    session('playback');
    $('mic').classList.remove('on');
    $('mic').lastElementChild.textContent = 'Record again';
    const all = new Float32Array(samples);
    pieces.reduce((at, p) => (all.set(p, at), at + p.length), 0);
    setTake(all, c.sampleRate);
    controls();
  } };
  node.port.onmessage = ({ data }) => {
    pieces.push(data);
    samples += data.length;
    since += data.length;
    loudest = Math.max(loudest, peak(data));
    if (since < c.sampleRate / 25) return;
    levels.push(loudest);
    loudest = since = 0;
    drawWave(levels, true);
    $('clock').textContent = `${(samples / c.sampleRate).toFixed(1)} s`;
    if (samples / c.sampleRate >= LONGEST) recording?.stop();
  };
  source.connect(node);
  take = null;
  show($('take'), false);
  show($('stages'), false);
  show($('trained'), false);
  $('mic').classList.add('on');
  $('mic').lastElementChild.textContent = 'Stop recording';
  controls();
}
$('mic').onclick = () => (recording ? recording.stop() : startRecording());

const ownWords = () => $('script').hidden;
function setScript() {
  const { scripts } = LANGUAGES[$('language').value];
  $('script').textContent = scripts[script % scripts.length];
  show($('other'), scripts.length > 1 && !ownWords());
}
function useOwnWords(on) {
  show($('words'), on && !pocket());
  show($('script'), !on);
  $('how').textContent = !on ? 'Read this aloud with the rhythm and expression you want to hear.'
    : pocket() ? 'Speak naturally in English for 5 to 8 seconds. No transcript needed.'
    : 'Speak for 5 to 8 seconds and write down exactly what you said.';
  $('own').textContent = on ? 'Read a sentence instead' : 'Use my own words';
  setScript();
}
$('own').onclick = () => useOwnWords(!ownWords());
$('other').onclick = () => { script++; setScript(); };
$('language').onchange = () => {
  if (take) take.language = $('language').value;
  script = 0;
  setScript();
};
$('pick').onclick = () => $('upload').click();
$('upload').onchange = async () => {
  const [chosen] = $('upload').files;
  $('upload').value = '';
  if (!chosen) return;
  problem('');
  try {
    const audio = await context(false).decodeAudioData(await chosen.arrayBuffer());
    if (audio.duration > 20) return problem('That recording is longer than 20 seconds. Trim it to the clearest 5 to 8 seconds and upload it again.');
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) audio.getChannelData(c).forEach((v, i) => { mono[i] += v / audio.numberOfChannels; });
    $('transcript').value = '';
    useOwnWords(true);
    setTake(mono, audio.sampleRate);
  } catch { problem("This browser can't read that file. Try a WAV, MP3 or M4A recording."); }
};
$('consent').onchange = controls;

// ---- training: the model encodes the recording once, and the result is the voice ----

const stage = (name) => {
  let state = 'done';
  for (const li of $('stages').children) {
    if (li.dataset.stage === name) state = 'now';
    li.className = state;
    if (state === 'now') state = '';
  }
};
const WARNINGS = [[1, 'There was under 3 seconds of speech, so it may sound less like you.'], [2, 'The recording is long, so speech will start more slowly.'],
  [4, 'There may be a noise right at the start or end.'], [8, 'Some words may not match the text.']];

// Pocket’s encoder expects mono 24 kHz. Use the browser's band-limited resampler.
async function samplesForModel({ samples, rate }) {
  if (!pocket() || rate === RATE) return { samples: samples.slice(), rate };
  const offline = new OfflineAudioContext(1, Math.ceil(samples.length * RATE / rate), RATE);
  const source = offline.createBufferSource();
  source.buffer = offline.createBuffer(1, samples.length, rate);
  source.buffer.copyToChannel(samples, 0);
  source.connect(offline.destination);
  source.start();
  return { samples: (await offline.startRendering()).getChannelData(0).slice(), rate: RATE };
}

$('train').onclick = async () => {
  if (!take || !$('consent').checked || training) return;
  const language = $('language').value;
  const transcript = pocket() ? '' : ownWords() ? $('transcript').value.trim() : $('script').textContent;
  if (!pocket() && !transcript) { problem('Write down every word said in the recording for NeuTTS.'); return $('transcript').focus(); }
  problem('');
  clearOutput();
  $('review').pause();
  training = true;
  controls();
  show($('trained'), false);
  show($('stages'));
  try {
    stage('wait');
    await getModel();
    stage('listen');
    const { samples, rate } = await samplesForModel(take);
    const { voice: bytes, warnings, ms } = await ask('clone', { samples, rate, transcript, language }, [samples.buffer]);
    stage('ready');
    await ask('voice', { bytes, transcript, language });
    inUse = 'mine';
    model.mine = { bytes, transcript, language };
    modelNote();
    const saved = await keepMine(model);
    listVoices('mine');
    $('speech-language').value = language;
    suggest();
    stage('');
    const advice = WARNINGS.filter(([bit]) => warnings & bit).map(([, text]) => text);
    $('trained').textContent = [`Your ${model.name} voice is ready. Training took ${(ms / 1000).toFixed(1)} seconds.`,
      ...(saved ? [] : ['This voice is available only until you close the tab.']), ...advice, ...(advice.length ? ['Recording again may help.'] : [])].join(' ');
    show($('trained'));
    $('speak').scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (error) {
    show($('stages'), false);
    problem(error.message);
  }
  training = false;
  controls();
};

// ---- voices: mine stays on this device ----

let inUse = null;

async function keepMine({ shelf, mine }) {
  try {
    const metadata = encodeURIComponent(JSON.stringify({ transcript: mine.transcript, language: mine.language }));
    await (await caches.open(shelf)).put('voice', new Response(new Blob([mine.bytes]), { headers: { 'x-voice': metadata } }));
    return true;
  } catch { return false; }
}
async function findMine(engine) {
  try {
    const kept = await cachedFile(await caches.open(engine.shelf), 'voice');
    if (kept) engine.mine = { bytes: new Uint8Array(await kept.arrayBuffer()), ...JSON.parse(decodeURIComponent(kept.headers.get('x-voice'))) };
  } catch { /* nothing kept */ }
}
function listVoices(chosen = model.mine ? 'mine' : Object.keys(model.voices)[0]) {
  $('voice').replaceChildren(...(model.mine ? [new Option('My voice', 'mine')] : []),
    ...Object.entries(model.voices).map(([id, v]) => new Option(v.name, id)));
  $('voice').value = chosen;
  $('forget').textContent = `Delete my ${model.name} voice from this device`;
  show($('forget'), !!model.mine);
}
async function useVoice(it) {
  const id = $('voice').value;
  if (inUse === id) return;
  const engine = worker;
  const voice = id === 'mine' ? model.mine : model.voices[id];
  if (!pocket() && !voice.bytes) {
    const response = await fetch(`voices/${id}.mtv`);
    if (!response.ok) throw new Error(`Could not load ${voice.name}. Try again.`);
    voice.bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (worker !== engine || now !== it) return;
  await ask('voice', { name: id, bytes: voice.bytes, transcript: voice.transcript, language: voice.language });
  if (worker === engine) inUse = id;
}
$('forget').onclick = async () => {
  const selected = model;
  clearOutput();
  try { await caches.delete(selected.shelf); }
  catch { return problem('The browser could not delete the saved voice. Try clearing site data.'); }
  selected.mine = null;
  if (selected !== model) return;
  const reload = loaded;
  releaseWorker();
  listVoices();
  $('review').pause();
  URL.revokeObjectURL($('review').src);
  $('review').removeAttribute('src');
  take = null;
  $('consent').checked = false;
  $('transcript').value = $('clock').textContent = '';
  drawWave([], false);
  show($('take'), false);
  show($('stages'), false);
  show($('trained'), false);
  modelNote();
  $('status').textContent = `Your ${model.name} voice was deleted from this device.`;
  if (reload) getModel().catch(() => {});
};

// ---- speaking ----

let runs = 0, now = null;

const isExample = text => Object.values(LANGUAGES).some(l => l.text === text.trim());

function countText() {
  const text = $('text').value;
  const language = $('speech-language').value;
  const characters = language === 'ko';
  const count = characters ? (text.match(/[\p{L}\p{N}]/gu) || []).length
    : text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
  const unit = characters ? 'character' : 'word';
  const rates = { ko: 320, en: pocket() ? 165 : 180 };
  const perMinute = rates[language] ?? 150;
  const minutes = count / (perMinute * Number($('speed').value));
  $('count').textContent = count.toLocaleString('en') + ' ' + unit + (count === 1 ? '' : 's') +
    (minutes >= 1 ? ' · About ' + Math.round(minutes) + ' min' : '');
}

function suggest() {
  const typed = $('text').value;
  if (!typed.trim() || isExample(typed)) $('text').value = LANGUAGES[$('speech-language').value].text;
  countText();
}
$('speech-language').onchange = suggest;
$('text').oninput = countText;
$('speed').onchange = countText;
$('open-text').onclick = () => $('document').click();
$('document').onchange = async () => {
  const [file] = $('document').files;
  $('document').value = '';
  if (!file || now) return;
  problem('');
  try {
    if (!/\.txt$/i.test(file.name) && file.type !== 'text/plain') throw new Error();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (now) return;
    if (text.includes('\0') || !text.trim()) throw new Error();
    const typed = $('text').value;
    if (typed.trim() && !isExample(typed) && !confirm('Replace the current text with this document?')) return;
    $('text').value = text;
    $('text').scrollTop = 0;
    countText();
  } catch { problem('Choose a plain text (.txt) file saved as UTF-8, or paste the text into the box.'); }
};

function clock(seconds) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}

function duration(seconds) {
  if (seconds < 60) return seconds.toFixed(1) + ' seconds';
  const rounded = Math.round(seconds);
  return `${Math.floor(rounded / 60)} min ${rounded % 60} s`;
}

// Desktop readers can look ahead even while the worker is preparing a passage.
// Replace the preview with timed words in place, keeping the text below stable.
function prepareReader(phrases) {
  const box = $('spoken');
  const preview = document.createDocumentFragment();
  for (const { text } of phrases) {
    const line = document.createElement('div');
    line.className = 'upcoming';
    line.textContent = text;
    preview.append(line);
  }
  box.replaceChildren(preview);
  box.scrollTop = 0;
  if (phrases.length > 1 && matchMedia('(min-width: 52rem)').matches &&
      box.getBoundingClientRect().bottom > innerHeight) {
    $('say').parentElement.scrollIntoView({ block: 'start' });
  }
}

listeners.sentence = ({ run }) => {
  if (now?.run !== run) return;
  const base = now.player.made;
  if (now.words.at(-1)?.end === Infinity) now.words.at(-1).end = base;
  now.starts.push(base);
  now.line = $('spoken').children[now.starts.length - 1];
  now.remaining = now.line.firstChild;
  if (!matchMedia('(min-width: 52rem)').matches) now.remaining.data = '';
  $('status').textContent = now.total > 1 ? `Generating passage ${now.starts.length} of ${now.total}…` : 'Generating audio…';
};
listeners.audio = ({ run, pcm }) => { if (now?.run === run) now.player.push(pcm); };
listeners.word = ({ run, word, start, end }) => {
  if (now?.run !== run) return;
  const span = document.createElement('span');
  span.textContent = word;
  now.line.classList.remove('upcoming');
  const remaining = now.remaining.data;
  now.remaining.data = remaining.startsWith(word) ? remaining.slice(word.length).trimStart() : '';
  now.remaining.before(span, ' ');
  const base = now.starts.at(-1);
  now.words.push({ span, start: base + start, end: base + end });
};

// The worker can be many paragraphs ahead of playback. Advance each word only once.
function highlight(it, p) {
  const { words } = it;
  while (it.index < words.length && p >= words[it.index].end) {
    words[it.index++].span.className = 'said';
  }
  const word = words[it.index];
  if (!word || p < word.start || word.span.className === 'now') return;
  word.span.className = 'now';
  const box = $('spoken');
  const top = word.span.offsetTop, bottom = top + word.span.offsetHeight;
  if (top < box.scrollTop || bottom > box.scrollTop + box.clientHeight) {
    const line = parseFloat(getComputedStyle(box).lineHeight);
    box.scrollTop = Math.max(0, (Math.round(top / line) - 1) * line);
  }
}

function follow(it) {
  if (now !== it) return;
  const { player, starts, total } = it;
  const p = player.position();
  if (player.playing && !player.paused) {
    highlight(it, p);
    while (it.part + 1 < starts.length && p >= starts[it.part + 1]) it.part++;
  }
  const buffering = !player.playing || player.starved;
  const label = player.paused ? 'Paused' : buffering ? 'Buffering' : 'Reading';
  const passage = label + (total > 1 ? ` · Passage ${it.part + 1} of ${total}` : '');
  const elapsed = clock(p) + (player.finished ? ' / ' + clock(player.made) : '');
  if ($('passage').textContent !== passage) $('passage').textContent = passage;
  if ($('elapsed').textContent !== elapsed) $('elapsed').textContent = elapsed;
  const end = starts[it.part + 1] ?? (player.finished ? player.made : null);
  const fraction = end > starts[it.part] ? (p - starts[it.part]) / (end - starts[it.part]) : 0;
  const progress = (it.part + fraction) / total;
  if ($('position').value !== progress) $('position').value = progress;
  if (player.over()) return endSpeaking();
  requestAnimationFrame(() => follow(it));
}

$('pause').onclick = () => {
  if (!now) return;
  now.player.togglePause();
  $('pause').textContent = now.player.paused ? 'Resume' : 'Pause';
};

function endSpeaking() {
  const current = now.words[now.index];
  if (current) current.span.className = 'said';
  $('spoken').querySelectorAll('.upcoming').forEach(line => line.remove());
  now.remaining?.remove();
  now = null;
  $('say').textContent = 'Read it aloud';
  show($('pause'), false);
  show($('reading'), false);
  controls();
}
function stopSpeaking() {
  if (!now) return;
  worker?.postMessage({ type: 'stop', run: now.run });
  now.player.stop();
  endSpeaking();
  $('status').textContent = '';
}

function clearOutput() {
  stopSpeaking();
  $('status').textContent = '';
  $('spoken').replaceChildren();
  show($('spoken'), false);
  URL.revokeObjectURL($('save').href);
  $('save').removeAttribute('href');
  show($('save'), false);
}

$('say').onclick = async () => {
  if (now) return stopSpeaking();
  const text = $('text').value;
  const language = $('speech-language').value;
  const phrases = phrasesOf(text, language);
  if (!phrases.length) return $('text').focus();
  const speed = Number($('speed').value);
  const temperature = pocket() ? Number($('variation').value) : undefined;
  problem('');
  clearOutput();
  $('review').pause();
  session('playback');
  const letters = phrases.reduce((n, p) => n + p.text.length, 0);
  const player = new Player(context(), letters * (language === 'ko' ? 0.16 : 0.065) / speed);
  const it = now = { run: ++runs, player, words: [], index: 0, starts: [], part: 0, total: phrases.length };
  controls();
  $('say').textContent = 'Stop';
  $('pause').textContent = 'Pause';
  show($('pause'));
  $('status').textContent = 'Getting ready to speak…';
  show($('spoken'));
  show($('reading'));
  prepareReader(phrases);
  follow(it);
  try {
    await useVoice(it);
    if (now !== it) return;
    player.began = performance.now();
    const { ms } = await ask('speak', { run: it.run, phrases, language, speed, temperature });
    if (now !== it) return;
    if (!player.made) throw new Error('The model returned no speech. Try a different sentence.');
    const file = player.finish();
    $('status').textContent = `${model.name} · ${duration(player.made)} at ${speed}× speed, made on this device in ${duration(ms / 1000)}.`;
    $('save').download = `my-voice-${$('model').value}.wav`;
    $('save').href = URL.createObjectURL(file);
    show($('save'));
  } catch (error) {
    if (now !== it) return;
    player.stop();
    endSpeaking();
    $('status').textContent = '';
    problem(error.message);
  }
};

// ---- start ----

const theirs = navigator.language?.slice(0, 2);
function modelNote() {
  const other = Object.values(MODELS).find(m => m !== model && m.mine);
  $('get-note').textContent = model.note;
  if (!model.mine && other) {
    $('get-note').textContent += ` Your ${other.name} voice is still saved. ` +
      (take ? 'Train this model on the same recording below.' : 'Record or upload a clip to make a voice for this model.');
  }
}

function selectModel() {
  if (model) {
    model.recordLanguage = $('language').value;
    model.speechLanguage = $('speech-language').value;
    model.voice = $('voice').value;
    clearOutput();
    releaseWorker();
  }
  model = MODELS[$('model').value];
  remember('speech-model', $('model').value);
  problem('');
  $('consent').checked = false;
  show($('trained'), false);
  show($('stages'), false);
  modelNote();
  $('current-model').textContent = model.name;
  $('download').textContent = pref(model.downloaded) ? 'Load the model' : 'Download the model';
  $('take-note').textContent = `This saves a voice for ${model.name} only. Switch models to reuse this recording before closing the tab.`;
  show($('language-label'), !pocket());
  show($('variation-label'), pocket());
  $('delivery').textContent = 'Leave a blank line for a longer pause.' +
    (pocket() ? ' Higher variation can change expression and pronunciation.' : '');
  const { languages } = model;
  const defaultLanguage = languages.includes(theirs) ? theirs : 'en';
  for (const id of ['language', 'speech-language']) {
    $(id).replaceChildren(...languages.map(code => new Option(LANGUAGES[code].name, code)));
  }
  $('language').value = languages.includes(take?.language) ? take.language : model.recordLanguage || defaultLanguage;
  $('speech-language').value = model.speechLanguage || model.mine?.language || defaultLanguage;
  listVoices(model.voice);
  useOwnWords(ownWords());
  suggest();
  controls();

  if (!pocket() && !window.crossOriginIsolated) {
    const cannotRun = () => {
      if (!pocket()) problem('NeuTTS needs browser threads. Try Pocket TTS for English, or open the page in Safari or Chrome outside an in-app browser.');
    };
    if (!('serviceWorker' in navigator) || sessionStorage.getItem('reloaded')) cannotRun();
    else window.noThreads?.then((refused) => refused && cannotRun());
  } else if (pref(model.downloaded)) getModel().catch(() => {});
}

await Promise.all(Object.values(MODELS).map(findMine));
$('model').value = pref('speech-model') === 'pocket' ? 'pocket' : 'neutts';
$('model').onchange = selectModel;
selectModel();

// A retired engine's cached embeddings cannot be used by either current model.
// Offer removal without silently deleting a returning visitor's private data.
const retired = ['hojo-light-v2', 'my-voice-hojo-v2'];
if (self.caches) caches.keys().then(keys => {
  if (!retired.some(key => keys.includes(key))) return;
  const remove = $('remove-previous');
  remove.textContent = 'Remove old Hojo files and voice';
  show(remove);
  remove.onclick = async () => {
    if (!confirm('Delete the old Hojo download and its saved voice? This cannot be undone. Your NeuTTS and Pocket TTS voices will stay on this device.')) return;
    try {
      await Promise.all(retired.map(key => caches.delete(key)));
      try { localStorage.removeItem('downloaded-hojo-v2'); } catch { /* private window */ }
      show(remove, false);
    } catch { problem('The browser could not remove the previous model.'); }
  };
}).catch(() => {});
drawWave([], false);
addEventListener('resize', () => { if (!recording && !take) drawWave([], false); });
