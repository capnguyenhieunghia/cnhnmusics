/* ============================================================
   DECKROOM — trình nghe nhạc
   ============================================================ */

/* ---------- STATE ---------- */
const state = {
  tracks: [],          // {id,title,artist,type,src,videoId,cover,duration,fileRef,visualizerBlocked}
  order: [],           // mảng chỉ số phát (đổi khi shuffle)
  orderPos: -1,        // vị trí hiện tại trong order
  isPlaying: false,
  shuffle: false,
  repeat: 'off',       // off | all | one
  volume: 80,
  muted: false,
  bassBoost: false,
  ytReady: false,
  ytPlayer: null,
  ytPendingVideoId: null,
  ytPendingAutoplay: false,
  audioCtxReady: false,
  showLyrics: false,
};
let trackSeq = 0;          // thứ tự thêm bài, dùng để giữ đúng vị trí sau khi tải lại trang
let lastLyricIndex = -1;   // dòng lời đang bôi sáng
let lyricsEditMode = false;

/* ---------- DOM ---------- */
const $ = (id) => document.getElementById(id);
const dom = {
  sidebar: $('sidebar'), sidebarOpen: $('sidebarOpen'), sidebarClose: $('sidebarClose'), backdrop: $('backdrop'),
  pickFolderBtn: $('pickFolderBtn'), folderInput: $('folderInput'),
  urlInput: $('urlInput'), addUrlBtn: $('addUrlBtn'), addHint: $('addHint'),
  sheetSyncBtn: $('sheetSyncBtn'),
  searchInput: $('searchInput'), trackCount: $('trackCount'),
  playlist: $('playlist'), clearAllBtn: $('clearAllBtn'),
  sourceBadge: $('sourceBadge'),
  vinyl: $('vinyl'), vinylLabel: $('vinylLabel'), vinylInitial: $('vinylInitial'), coverImg: $('coverImg'),
  tonearm: $('tonearm'), visualizer: $('visualizer'),
  lyricsBtn: $('lyricsBtn'), stageVinyl: $('stageVinyl'), stageLyrics: $('stageLyrics'),
  lyricsPanel: $('lyricsPanel'), lyricsScroll: $('lyricsScroll'),
  trackTitle: $('trackTitle'), trackArtist: $('trackArtist'),
  seekBar: $('seekBar'), timeCurrent: $('timeCurrent'), timeTotal: $('timeTotal'),
  shuffleBtn: $('shuffleBtn'), prevBtn: $('prevBtn'), playBtn: $('playBtn'), nextBtn: $('nextBtn'), repeatBtn: $('repeatBtn'), repeatDot: $('repeatDot'),
  playIcon: $('playIcon'), pauseIcon: $('pauseIcon'),
  muteBtn: $('muteBtn'), volumeBar: $('volumeBar'),
  bassBtn: $('bassBtn'),
  audioEl: $('audioPlayer'),
  ytHost: $('ytPlayerHost'),
};

/* ---------- UTILS ---------- */
function uid(){ return 't' + Math.random().toString(36).slice(2, 10); }
function formatTime(sec){
  if (!isFinite(sec) || sec == null || sec < 0) return '0:00';
  sec = Math.floor(sec);
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}
function escapeHtml(str){
  return String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function stripExt(name){ return name.replace(/\.[^/.]+$/, ''); }
function debounce(fn, ms){ let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function clamp(x, a, b){ return Math.max(a, Math.min(b, x)); }

/* ---------- CÀI ĐẶT NHẸ (localStorage: âm lượng, lặp, trộn, bass) ---------- */
const SETTINGS_KEY = 'deckroom_settings_v1';
function saveSettings(){
  try{
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      volume: state.volume, repeat: state.repeat, shuffle: state.shuffle, bassBoost: state.bassBoost,
    }));
  }catch(e){ /* bỏ qua */ }
}
function loadSettings(){
  try{
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (typeof data.volume === 'number') state.volume = data.volume;
    if (data.repeat) state.repeat = data.repeat;
    if (typeof data.shuffle === 'boolean') state.shuffle = data.shuffle;
    if (typeof data.bassBoost === 'boolean') state.bassBoost = data.bassBoost;
  }catch(e){ /* bỏ qua */ }
}

/* ---------- LƯU TRỮ LÂU DÀI TRÊN MÁY (IndexedDB) ----------
   Toàn bộ bài hát — kể cả file nhạc chọn từ thư mục máy — được lưu thật
   trong bộ nhớ của trình duyệt (IndexedDB), nên tải lại trang KHÔNG bị mất.
   Link MP3/YouTube chỉ lưu đường link; file máy được lưu nguyên khối dữ liệu (blob). */
const IDB_NAME = 'deckroomDB', IDB_VERSION = 1, IDB_STORE = 'tracks';
function openIDB(){
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('Trình duyệt không hỗ trợ IndexedDB'));
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbPutTrack(track){
  try{
    const db = await openIDB();
    const record = {
      id: track.id, seq: track.seq ?? 0, title: track.title, artist: track.artist, type: track.type,
      videoId: track.videoId || null, cover: track.cover || null,
      src: track.type === 'url' ? track.src : null,
      blob: track.type === 'local' ? track.fileRef : null,
      lyricsRaw: track.lyrics ? track.lyrics.raw : null,
      theme: track.theme || null,
      fromSheet: !!track.fromSheet,
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  }catch(e){
    console.warn('Không lưu được bài hát vào bộ nhớ máy:', e);
    dom.addHint.textContent = 'Lưu ý: không đủ dung lượng để lưu offline bài này — nó vẫn phát được nhưng có thể mất khi tải lại trang.';
  }
}
async function idbDeleteTrack(id){
  try{
    const db = await openIDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  }catch(e){ /* bỏ qua */ }
}
async function idbClearAll(){
  try{
    const db = await openIDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  }catch(e){ /* bỏ qua */ }
}
async function idbGetAllTracks(){
  try{
    const db = await openIDB();
    const records = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    return records.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  }catch(e){ return []; }
}
async function restoreTracksFromIDB(){
  const records = await idbGetAllTracks();
  records.forEach(rec => {
    const lyrics = rec.lyricsRaw ? { raw: rec.lyricsRaw, synced: parseLRC(rec.lyricsRaw) } : null;
    let src = rec.src, fileRef = null, visualizerBlocked = true;
    if (rec.type === 'local' && rec.blob){
      src = URL.createObjectURL(rec.blob);
      fileRef = rec.blob;
      visualizerBlocked = false;
    } else if (rec.type === 'url'){
      visualizerBlocked = false;
    }
    state.tracks.push({
      id: rec.id, seq: rec.seq, title: rec.title, artist: rec.artist, type: rec.type,
      src, videoId: rec.videoId, cover: rec.cover, fileRef, duration: null, visualizerBlocked, lyrics,
      theme: rec.theme || null, fromSheet: !!rec.fromSheet,
    });
    trackSeq = Math.max(trackSeq, (rec.seq ?? 0) + 1);
  });
}

/* ---------- AUDIO GRAPH (Web Audio API cho visualizer + bass boost) ---------- */
let audioCtx, sourceNode, analyser, bassFilter, freqData;
function setupAudioGraph(){
  if (state.audioCtxReady) return;
  try{
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    sourceNode = audioCtx.createMediaElementSource(dom.audioEl);
    bassFilter = audioCtx.createBiquadFilter();
    bassFilter.type = 'lowshelf';
    bassFilter.frequency.value = 150;
    bassFilter.gain.value = state.bassBoost ? 9 : 0;
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    freqData = new Uint8Array(analyser.frequencyBinCount);
    sourceNode.connect(bassFilter);
    bassFilter.connect(analyser);
    analyser.connect(audioCtx.destination);
    state.audioCtxReady = true;
  }catch(e){ console.warn('Không thể khởi tạo Web Audio API:', e); }
}
function resumeAudioCtx(){
  setupAudioGraph();
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
}

/* ---------- YOUTUBE ---------- */
window.onYouTubeIframeAPIReady = function(){
  state.ytPlayer = new YT.Player(dom.ytHost.appendChild(document.createElement('div')), {
    height: '1', width: '1',
    playerVars: { controls: 0, disablekb: 1, playsinline: 1 },
    events: {
      onReady: () => {
        state.ytReady = true;
        state.ytPlayer.setVolume(state.muted ? 0 : state.volume);
        if (state.ytPendingVideoId){
          state.ytPlayer.cueVideoById(state.ytPendingVideoId);
          if (state.ytPendingAutoplay) state.ytPlayer.playVideo();
          state.ytPendingVideoId = null;
        }
      },
      onStateChange: (e) => {
        if (e.data === YT.PlayerState.ENDED) onTrackEnded();
        if (e.data === YT.PlayerState.PLAYING){ state.isPlaying = true; syncPlayButton(); }
        if (e.data === YT.PlayerState.PAUSED){ state.isPlaying = false; syncPlayButton(); }
      }
    }
  });
};
async function fetchYoutubeMeta(track){
  try{
    const res = await fetch(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${track.videoId}`);
    const data = await res.json();
    if (data && !data.error){
      track.title = data.title || track.title;
      track.artist = data.author_name || 'YouTube';
      track.cover = data.thumbnail_url || null;
      renderPlaylist();
      if (getCurrentTrack() === track) updateNowPlayingUI();
      idbPutTrack(track);
    }
  }catch(e){ /* mạng chặn hoặc không có kết quả — giữ tiêu đề tạm */ }
}
function ytExtractId(url){
  const patterns = [
    /youtu\.be\/([A-Za-z0-9_-]{6,})/,
    /youtube\.com\/watch\?v=([A-Za-z0-9_-]{6,})/,
    /youtube\.com\/shorts\/([A-Za-z0-9_-]{6,})/,
    /youtube\.com\/embed\/([A-Za-z0-9_-]{6,})/,
  ];
  for (const p of patterns){ const m = url.match(p); if (m) return m[1]; }
  return null;
}

/* ---------- THÊM NHẠC: THƯ MỤC / KÉO-THẢ ---------- */
function handleFiles(fileList){
  const all = Array.from(fileList);
  const audioFiles = all.filter(f => /audio\//.test(f.type) || /\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(f.name));
  const lyricFiles = all.filter(f => /\.(lrc|txt)$/i.test(f.name));
  if (!audioFiles.length){
    dom.addHint.textContent = 'Không tìm thấy file nhạc (.mp3, .wav, .m4a, .ogg) trong lựa chọn vừa rồi.';
    return;
  }
  // gộp file lời (.lrc/.txt) theo tên file trùng với tên bài hát
  const lyricMap = new Map();
  lyricFiles.forEach(f => lyricMap.set(stripExt(f.name).toLowerCase(), f));

  const startLen = state.tracks.length;
  audioFiles.forEach(file => {
    const track = {
      id: uid(), seq: trackSeq++, title: stripExt(file.name), artist: 'Không rõ ca sĩ', type: 'local',
      src: URL.createObjectURL(file), fileRef: file, cover: null, duration: null, videoId: null,
      visualizerBlocked: false, lyrics: null,
    };
    state.tracks.push(track);
    const lyricFile = lyricMap.get(stripExt(file.name).toLowerCase());
    if (lyricFile){
      attachLyricsFile(lyricFile, track, false);
    } else {
      idbPutTrack(track);
    }
    readId3(track);
  });
  dom.addHint.textContent = `Đã thêm ${audioFiles.length} bài từ thư mục — đã lưu vào máy, tải lại trang sẽ không mất.`;
  rebuildOrder();
  renderPlaylist();
  if (startLen === 0 && state.tracks.length){ loadTrack(0, false); }
  saveSettings();
}
function readId3(track){
  if (typeof window.jsmediatags === 'undefined') return;
  window.jsmediatags.read(track.fileRef, {
    onSuccess: (tag) => {
      const tags = tag.tags || {};
      if (tags.title) track.title = tags.title;
      if (tags.artist) track.artist = tags.artist;
      if (tags.picture){
        const { data, format } = tags.picture;
        let binary = '';
        const chunk = 8192;
        for (let i = 0; i < data.length; i += chunk){
          binary += String.fromCharCode.apply(null, data.slice(i, i + chunk));
        }
        track.cover = `data:${format};base64,${btoa(binary)}`;
      }
      renderPlaylist();
      if (getCurrentTrack() === track) updateNowPlayingUI();
      idbPutTrack(track);
    },
    onError: () => { /* file không có tag ID3 — giữ tên file làm tiêu đề */ }
  });
}

/* đọc file .lrc/.txt và gắn vào track làm lời bài hát */
function attachLyricsFile(file, track, rerender){
  const reader = new FileReader();
  reader.onload = () => {
    const raw = String(reader.result || '');
    track.lyrics = { raw, synced: parseLRC(raw) };
    idbPutTrack(track);
    if (rerender){
      renderPlaylist();
      if (getCurrentTrack() === track && state.showLyrics) renderLyricsPanel();
    }
  };
  reader.onerror = () => { idbPutTrack(track); };
  reader.readAsText(file);
}

/* ---------- THÊM NHẠC: DÁN LINK ---------- */
function addUrlTrack(raw){
  const value = raw.trim();
  if (!value) return;
  const ytId = ytExtractId(value);
  let track;
  if (ytId){
    track = { id: uid(), seq: trackSeq++, title: 'Đang tải tiêu đề YouTube…', artist: 'YouTube', type: 'youtube',
      src: null, videoId: ytId, cover: null, duration: null, visualizerBlocked: true, lyrics: null };
    state.tracks.push(track);
    fetchYoutubeMeta(track);
  } else {
    let name = value;
    try{ name = decodeURIComponent(value.split('/').pop().split('?')[0]) || value; }catch(e){}
    track = { id: uid(), seq: trackSeq++, title: stripExt(name) || 'Bài hát từ link', artist: 'Link ngoài', type: 'url',
      src: value, videoId: null, cover: null, duration: null, visualizerBlocked: false, lyrics: null };
    state.tracks.push(track);
  }
  idbPutTrack(track);
  rebuildOrder();
  renderPlaylist();
  if (state.tracks.length === 1) loadTrack(0, false);
  dom.urlInput.value = '';
}

/* ---------- ĐỒNG BỘ TỪ GOOGLE SHEET ----------
   Sheet cần có các cột theo đúng thứ tự: Tên bài hát | tên ca sĩ | lời bài hát | chủ đề | link bài hát
   Sheet phải được chia sẻ ở chế độ "Bất kỳ ai có đường liên kết — Người xem" thì trang mới đọc được.
   Mỗi lần đồng bộ: dòng mới → thêm bài mới; dòng đã có → cập nhật lại thông tin; dòng bị xoá/để trống → gỡ bài (chỉ gỡ bài đến từ Sheet, không đụng tới nhạc người dùng tự thêm). */
const SHEET_ID = '1toFTG2-D4BOoldTbg4D32h7T0dXGYjessMW5gqN6vjQ';
const SHEET_CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=0`;
const SHEET_SYNC_INTERVAL_MS = 45000;
let sheetSyncing = false;

// bộ phân tích CSV đơn giản, hỗ trợ trường có dấu ngoặc kép chứa dấu phẩy/xuống dòng (vd: lời bài hát nhiều dòng)
function parseCSV(text){
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++){
    const c = text[i];
    if (inQuotes){
      if (c === '"'){
        if (text[i + 1] === '"'){ field += '"'; i++; }
        else { inQuotes = false; }
      } else {
        field += c;
      }
    } else if (c === '"'){
      inQuotes = true;
    } else if (c === ','){
      row.push(field); field = '';
    } else if (c === '\r'){
      // bỏ qua, \n phía sau sẽ kết thúc dòng
    } else if (c === '\n'){
      row.push(field); rows.push(row); row = []; field = '';
    } else {
      field += c;
    }
  }
  if (field.length || row.length){ row.push(field); rows.push(row); }
  return rows;
}

async function syncFromSheet(showFeedback){
  if (sheetSyncing) return;
  sheetSyncing = true;
  dom.sheetSyncBtn?.classList.add('syncing');
  if (showFeedback) dom.addHint.textContent = 'Đang đồng bộ từ Google Sheet…';
  try{
    const res = await fetch(SHEET_CSV_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const rows = parseCSV(text).filter(r => r.some(c => (c || '').trim()));
    const dataRows = rows.slice(1); // bỏ dòng tiêu đề

    const seenIds = new Set();
    let added = 0, updated = 0;

    dataRows.forEach((cols, i) => {
      const rowNum = i + 2; // số dòng thật trên Sheet (dòng 1 là tiêu đề)
      const title = (cols[0] || '').trim();
      const artist = (cols[1] || '').trim();
      const lyricsRaw = (cols[2] || '').trim();
      const theme = (cols[3] || '').trim();
      const link = (cols[4] || '').trim();
      if (!link) return; // chưa có link thì chưa phát được — bỏ qua dòng này

      const id = `sheet-${rowNum}`;
      seenIds.add(id);
      const ytId = ytExtractId(link);
      const lyrics = lyricsRaw ? { raw: lyricsRaw, synced: parseLRC(lyricsRaw) } : null;
      const existing = state.tracks.find(t => t.id === id);

      if (existing){
        existing.title = title || existing.title;
        existing.artist = artist || 'Không rõ ca sĩ';
        existing.theme = theme || null;
        existing.lyrics = lyrics;
        if (ytId){
          existing.type = 'youtube'; existing.videoId = ytId; existing.src = null; existing.visualizerBlocked = true;
        } else {
          existing.type = 'url'; existing.src = link; existing.videoId = null; existing.visualizerBlocked = false;
        }
        idbPutTrack(existing);
        updated++;
      } else {
        const track = ytId
          ? { id, seq: trackSeq++, title: title || 'Đang tải tiêu đề YouTube…', artist: artist || 'YouTube', type: 'youtube',
              src: null, videoId: ytId, cover: null, duration: null, visualizerBlocked: true, lyrics, theme: theme || null, fromSheet: true }
          : { id, seq: trackSeq++, title: title || 'Bài hát từ Sheet', artist: artist || 'Không rõ ca sĩ', type: 'url',
              src: link, videoId: null, cover: null, duration: null, visualizerBlocked: false, lyrics, theme: theme || null, fromSheet: true };
        state.tracks.push(track);
        if (ytId) fetchYoutubeMeta(track);
        idbPutTrack(track);
        added++;
      }
    });

    // gỡ các bài từng đến từ Sheet nhưng dòng tương ứng nay đã bị xoá / không còn link
    const currentTrack = getCurrentTrack();
    const currentWasFromSheet = currentTrack?.fromSheet && !seenIds.has(currentTrack.id);
    let removed = 0;
    for (let idx = state.tracks.length - 1; idx >= 0; idx--){
      const t = state.tracks[idx];
      if (t.fromSheet && !seenIds.has(t.id)){
        if (t.type === 'local' && t.src) URL.revokeObjectURL(t.src);
        idbDeleteTrack(t.id);
        state.tracks.splice(idx, 1);
        removed++;
      }
    }

    rebuildOrder();
    renderPlaylist();
    if (currentWasFromSheet){
      if (state.tracks.length) loadTrack(0, false);
      else { stopPlayback(); resetNowPlayingUI(); }
    } else if (getCurrentTrack()){
      updateNowPlayingUI();
    } else if (state.tracks.length){
      loadTrack(0, false);
    }

    if (showFeedback){
      const parts = [];
      if (added) parts.push(`+${added} bài mới`);
      if (updated) parts.push(`${updated} bài cập nhật`);
      if (removed) parts.push(`${removed} bài đã gỡ`);
      dom.addHint.textContent = parts.length ? `Đồng bộ Google Sheet: ${parts.join(', ')}.` : 'Đồng bộ Google Sheet: không có gì thay đổi.';
    }
  }catch(e){
    console.warn('Không đồng bộ được Google Sheet:', e);
    if (showFeedback) dom.addHint.textContent = 'Không đồng bộ được Google Sheet — kiểm tra Sheet đã chia sẻ ở chế độ "Bất kỳ ai có đường liên kết" và kết nối mạng chưa.';
  }finally{
    sheetSyncing = false;
    dom.sheetSyncBtn?.classList.remove('syncing');
  }
}
dom.sheetSyncBtn?.addEventListener('click', () => syncFromSheet(true));

/* ---------- XOÁ BÀI / TOÀN BỘ ---------- */
function removeTrack(index){
  const wasCurrent = index === getCurrentTrackIndex();
  const track = state.tracks[index];
  if (track && track.type === 'local' && track.src) URL.revokeObjectURL(track.src);
  if (track) idbDeleteTrack(track.id);
  state.tracks.splice(index, 1);
  rebuildOrder();
  if (!state.tracks.length){
    stopPlayback(); resetNowPlayingUI();
  } else if (wasCurrent){
    loadTrack(clamp(index, 0, state.tracks.length - 1), state.isPlaying);
  }
  renderPlaylist();
}
function clearAll(){
  if (!state.tracks.length) return;
  if (!confirm('Xoá toàn bộ danh sách phát? (Kể cả các bài đã lưu trên máy)')) return;
  state.tracks.forEach(t => { if (t.type === 'local' && t.src) URL.revokeObjectURL(t.src); });
  state.tracks = [];
  state.order = []; state.orderPos = -1;
  idbClearAll();
  stopPlayback(); resetNowPlayingUI(); renderPlaylist();
}

/* ---------- TRẬT TỰ PHÁT (SHUFFLE) ---------- */
function rebuildOrder(){
  const currentTrackId = getCurrentTrack()?.id;
  state.order = state.tracks.map((_, i) => i);
  if (state.shuffle){
    for (let i = state.order.length - 1; i > 0; i--){
      const j = Math.floor(Math.random() * (i + 1));
      [state.order[i], state.order[j]] = [state.order[j], state.order[i]];
    }
  }
  const idx = state.tracks.findIndex(t => t.id === currentTrackId);
  state.orderPos = idx === -1 ? -1 : state.order.indexOf(idx);
}
function getCurrentTrackIndex(){ return state.orderPos === -1 ? -1 : state.order[state.orderPos]; }
function getCurrentTrack(){ const i = getCurrentTrackIndex(); return i == null || i < 0 ? null : state.tracks[i]; }

/* ---------- PHÁT / TẠM DỪNG ---------- */
function loadTrack(index, autoplay){
  if (index < 0 || index >= state.tracks.length) return;
  const posInOrder = state.order.indexOf(index);
  state.orderPos = posInOrder === -1 ? 0 : posInOrder;
  const track = state.tracks[index];

  // dừng nguồn đang phát trước đó
  dom.audioEl.pause();
  if (state.ytPlayer && state.ytReady) state.ytPlayer.pauseVideo();

  if (track.type === 'youtube'){
    dom.audioEl.removeAttribute('src');
    if (state.ytReady){
      state.ytPlayer.cueVideoById(track.videoId);
      if (autoplay) state.ytPlayer.playVideo();
    } else {
      state.ytPendingVideoId = track.videoId;
      state.ytPendingAutoplay = autoplay;
    }
  } else {
    resumeAudioCtx();
    loadAudioSrc(track, track.type === 'url'); // thử CORS cho link ngoài để dùng visualizer
    if (autoplay) dom.audioEl.play().catch(() => {});
  }
  state.isPlaying = !!autoplay;
  lastLyricIndex = -1;
  lyricsEditMode = false;
  updateNowPlayingUI();
  syncPlayButton();
  renderPlaylist();
  if (state.showLyrics) renderLyricsPanel();
}
function loadAudioSrc(track, tryCors){
  dom.audioEl.crossOrigin = tryCors ? 'anonymous' : null;
  dom.audioEl.src = track.src;
  dom.audioEl.load();
}
// nếu link ngoài chặn CORS, phát lại không dùng Web Audio (mất hiệu ứng visualizer nhưng vẫn nghe được)
dom.audioEl.addEventListener('error', () => {
  const track = getCurrentTrack();
  if (track && track.type === 'url' && dom.audioEl.crossOrigin === 'anonymous'){
    track.visualizerBlocked = true;
    loadAudioSrc(track, false);
    if (state.isPlaying) dom.audioEl.play().catch(() => {});
  }
});

function play(){
  const track = getCurrentTrack();
  if (!track){ if (state.tracks.length) loadTrack(0, true); return; }
  resumeAudioCtx();
  if (track.type === 'youtube'){
    if (state.ytReady) state.ytPlayer.playVideo();
  } else {
    dom.audioEl.play().catch(() => {});
  }
  state.isPlaying = true;
  syncPlayButton();
}
function pause(){
  const track = getCurrentTrack();
  if (track && track.type === 'youtube'){ if (state.ytReady) state.ytPlayer.pauseVideo(); }
  else dom.audioEl.pause();
  state.isPlaying = false;
  syncPlayButton();
}
function togglePlay(){ state.isPlaying ? pause() : play(); }
function stopPlayback(){
  dom.audioEl.pause(); dom.audioEl.removeAttribute('src');
  if (state.ytPlayer && state.ytReady) state.ytPlayer.stopVideo();
  state.isPlaying = false; syncPlayButton();
}
function playNext(manual){
  if (!state.order.length) return;
  if (state.repeat === 'one' && !manual){ loadTrack(getCurrentTrackIndex(), true); return; }
  let next = state.orderPos + 1;
  if (next >= state.order.length){
    if (state.repeat === 'all') next = 0;
    else { state.isPlaying = false; syncPlayButton(); return; }
  }
  state.orderPos = next;
  loadTrack(state.order[next], true);
}
function playPrev(){
  if (!state.order.length) return;
  let prev = state.orderPos - 1;
  if (prev < 0) prev = state.repeat === 'all' ? state.order.length - 1 : 0;
  state.orderPos = prev;
  loadTrack(state.order[prev], true);
}
function onTrackEnded(){ playNext(false); }
dom.audioEl.addEventListener('ended', onTrackEnded);

/* ---------- TIẾN ĐỘ / SEEK ---------- */
let seekDragging = false;
function tickProgress(){
  const track = getCurrentTrack();
  if (track){
    let cur = 0, dur = 0;
    if (track.type === 'youtube' && state.ytReady && state.ytPlayer.getCurrentTime){
      cur = state.ytPlayer.getCurrentTime() || 0;
      dur = state.ytPlayer.getDuration() || 0;
    } else {
      cur = dom.audioEl.currentTime || 0;
      dur = dom.audioEl.duration || 0;
    }
    if (!seekDragging){
      dom.seekBar.value = dur ? Math.round((cur / dur) * 1000) : 0;
    }
    dom.timeCurrent.textContent = formatTime(cur);
    dom.timeTotal.textContent = formatTime(dur);
    if (dur && track.duration !== dur) track.duration = dur;
    updateLyricsHighlight(cur);
  }
  drawVisualizer();
  requestAnimationFrame(tickProgress);
}
dom.seekBar.addEventListener('input', () => { seekDragging = true; });
dom.seekBar.addEventListener('change', () => {
  const track = getCurrentTrack();
  const frac = Number(dom.seekBar.value) / 1000;
  if (track){
    if (track.type === 'youtube' && state.ytReady){
      const dur = state.ytPlayer.getDuration() || 0;
      state.ytPlayer.seekTo(dur * frac, true);
    } else {
      const dur = dom.audioEl.duration || 0;
      dom.audioEl.currentTime = dur * frac;
    }
  }
  seekDragging = false;
});

/* ---------- ÂM LƯỢNG ---------- */
function applyVolume(){
  const v = state.muted ? 0 : state.volume;
  dom.audioEl.volume = v / 100;
  if (state.ytPlayer && state.ytReady) state.ytPlayer.setVolume(v);
  dom.muteBtn.textContent = state.muted || v === 0 ? '🔇' : (v < 50 ? '🔉' : '🔊');
}
dom.volumeBar.addEventListener('input', () => {
  state.volume = Number(dom.volumeBar.value);
  state.muted = false;
  applyVolume();
  saveSettings();
});
dom.muteBtn.addEventListener('click', () => { state.muted = !state.muted; applyVolume(); });

/* ---------- BASS BOOST ---------- */
dom.bassBtn.addEventListener('click', () => {
  state.bassBoost = !state.bassBoost;
  dom.bassBtn.classList.toggle('active', state.bassBoost);
  resumeAudioCtx();
  if (bassFilter) bassFilter.gain.value = state.bassBoost ? 9 : 0;
  saveSettings();
});

/* ---------- SHUFFLE / REPEAT ---------- */
dom.shuffleBtn.addEventListener('click', () => {
  state.shuffle = !state.shuffle;
  dom.shuffleBtn.classList.toggle('active', state.shuffle);
  rebuildOrder();
  saveSettings();
});
dom.repeatBtn.addEventListener('click', () => {
  state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
  dom.repeatBtn.classList.toggle('active', state.repeat !== 'off');
  dom.repeatDot.hidden = state.repeat !== 'one';
  saveSettings();
});

/* ---------- LỜI BÀI HÁT (do người dùng tự cung cấp: dán tay hoặc file .lrc/.txt của họ) ---------- */
// Phân tích định dạng .lrc chuẩn [mm:ss.xx]nội dung. Trả về mảng {time,text} hoặc null nếu không phải lời đồng bộ.
function parseLRC(text){
  if (!text) return null;
  const tagRe = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const lines = text.split(/\r?\n/);
  const result = [];
  let foundAny = false;
  lines.forEach(line => {
    const tags = [...line.matchAll(tagRe)];
    if (!tags.length) return;
    foundAny = true;
    const content = line.replace(tagRe, '').trim();
    tags.forEach(m => {
      const min = Number(m[1]), sec = Number(m[2]), ms = Number((m[3] || '0').padEnd(3, '0'));
      result.push({ time: min * 60 + sec + ms / 1000, text: content });
    });
  });
  if (!foundAny) return null;
  return result.sort((a, b) => a.time - b.time);
}

function toggleLyricsView(){
  state.showLyrics = !state.showLyrics;
  dom.lyricsBtn.classList.toggle('active', state.showLyrics);
  dom.stageVinyl.hidden = state.showLyrics;
  dom.stageLyrics.hidden = !state.showLyrics;
  lyricsEditMode = false;
  lastLyricIndex = -1;
  if (state.showLyrics) renderLyricsPanel();
}

function renderLyricsPanel(){
  const track = getCurrentTrack();
  const panel = dom.lyricsPanel;
  panel.innerHTML = '';

  if (!track){
    panel.innerHTML = `<div class="lyrics-empty"><p>Chưa phát bài nào để hiển thị lời.</p></div>`;
    return;
  }

  const hasLyrics = track.lyrics && track.lyrics.raw && track.lyrics.raw.trim();
  if (hasLyrics && !lyricsEditMode){
    if (track.lyrics.synced){
      track.lyrics.synced.forEach((line, i) => {
        const div = document.createElement('div');
        div.className = 'lyric-line';
        div.dataset.index = i;
        div.textContent = line.text || '♪';
        panel.appendChild(div);
      });
    } else {
      const p = document.createElement('p');
      p.className = 'lyrics-plain';
      p.textContent = track.lyrics.raw;
      panel.appendChild(p);
    }
    const editLink = document.createElement('div');
    editLink.className = 'lyrics-edit-toggle';
    editLink.textContent = 'Sửa lời bài hát này';
    editLink.addEventListener('click', () => { lyricsEditMode = true; renderLyricsPanel(); });
    panel.appendChild(editLink);
    return;
  }

  // chế độ trống hoặc chỉnh sửa: cho người dùng tự dán lời họ có, hoặc đính kèm file .lrc/.txt
  const wrap = document.createElement('div');
  wrap.className = 'lyrics-empty';
  wrap.innerHTML = `
    <p>${hasLyrics ? 'Chỉnh sửa lời bài hát' : 'Chưa có lời cho bài này'}<br><small>Dán lời bạn có sẵn, hoặc đính kèm file .lrc/.txt (dùng định dạng [mm:ss.xx] để lời chạy theo nhạc).</small></p>
    <textarea id="lyricsTextarea" placeholder="Dán lời bài hát ở đây…"></textarea>
    <div class="lyrics-actions">
      <button class="btn btn-solid" id="saveLyricsBtn">Lưu lời</button>
      <button class="btn btn-ghost" id="attachLrcBtn">📄 Đính kèm file .lrc/.txt</button>
      <input type="file" id="lrcFileInput" accept=".lrc,.txt" hidden>
    </div>`;
  panel.appendChild(wrap);
  const textarea = wrap.querySelector('#lyricsTextarea');
  if (hasLyrics) textarea.value = track.lyrics.raw;

  wrap.querySelector('#saveLyricsBtn').addEventListener('click', () => {
    const raw = textarea.value.trim();
    track.lyrics = raw ? { raw, synced: parseLRC(raw) } : null;
    idbPutTrack(track);
    lyricsEditMode = false;
    renderPlaylist();
    renderLyricsPanel();
  });
  const lrcInput = wrap.querySelector('#lrcFileInput');
  wrap.querySelector('#attachLrcBtn').addEventListener('click', () => lrcInput.click());
  lrcInput.addEventListener('change', (e) => {
    if (e.target.files[0]){
      attachLyricsFile(e.target.files[0], track, true);
      lyricsEditMode = false;
    }
    e.target.value = '';
  });
}

function updateLyricsHighlight(currentTime){
  const track = getCurrentTrack();
  if (!state.showLyrics || !track || !track.lyrics || !track.lyrics.synced) return;
  const lines = track.lyrics.synced;
  let idx = -1;
  for (let i = 0; i < lines.length; i++){
    if (lines[i].time <= currentTime) idx = i; else break;
  }
  if (idx === lastLyricIndex) return;
  const prevEl = dom.lyricsPanel.querySelector(`.lyric-line[data-index="${lastLyricIndex}"]`);
  if (prevEl) prevEl.classList.remove('active');
  const nextEl = dom.lyricsPanel.querySelector(`.lyric-line[data-index="${idx}"]`);
  if (nextEl){
    nextEl.classList.add('active');
    nextEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  lastLyricIndex = idx;
}

/* ---------- UI: PLAYLIST ---------- */
function renderPlaylist(){
  const query = dom.searchInput.value.trim().toLowerCase();
  dom.playlist.innerHTML = '';
  const currentIndex = getCurrentTrackIndex();
  let shown = 0;
  state.tracks.forEach((track, index) => {
    const hay = `${track.title} ${track.artist}`.toLowerCase();
    if (query && !hay.includes(query)) return;
    shown++;
    const li = document.createElement('li');
    li.className = 'track-item' + (index === currentIndex ? ' active' : '');
    const badgeClass = track.fromSheet ? 'sheet' : track.type === 'youtube' ? 'youtube' : track.type === 'url' ? 'url' : 'local';
    const badgeText = track.fromSheet ? 'SHEET' : track.type === 'youtube' ? 'YOUTUBE' : track.type === 'url' ? 'LINK' : 'MÁY';
    li.innerHTML = `
      <span class="track-idx">${(index + 1).toString().padStart(2, '0')}</span>
      <span class="track-meta">
        <span class="t-title">${escapeHtml(track.title)}</span>
        <span class="t-sub"><span class="badge ${badgeClass}">${badgeText}</span>${escapeHtml(track.artist || '')}${track.theme ? ' · ' + escapeHtml(track.theme) : ''}</span>
      </span>
      <button class="track-remove" title="Xoá bài này">✕</button>`;
    li.querySelector('.track-meta').addEventListener('click', () => loadTrack(index, true));
    li.querySelector('.track-remove').addEventListener('click', (e) => { e.stopPropagation(); removeTrack(index); });
    dom.playlist.appendChild(li);
  });
  dom.trackCount.textContent = `${shown} bài${query ? ` / ${state.tracks.length}` : ''}`;
}
dom.searchInput.addEventListener('input', debounce(renderPlaylist, 120));

/* ---------- UI: NOW PLAYING ---------- */
function updateNowPlayingUI(){
  const track = getCurrentTrack();
  if (!track){ resetNowPlayingUI(); return; }
  dom.trackTitle.textContent = track.title;
  dom.trackArtist.textContent = track.artist || '—';
  dom.sourceBadge.textContent = track.type === 'youtube' ? 'YouTube' : track.type === 'url' ? 'Link ngoài' : 'Thư mục máy';
  if (track.cover){
    dom.coverImg.src = track.cover; dom.coverImg.hidden = false; dom.vinylInitial.style.display = 'none';
  } else {
    dom.coverImg.hidden = true; dom.vinylInitial.style.display = 'block';
    dom.vinylInitial.textContent = (track.title || '♪').trim().charAt(0).toUpperCase();
  }
}
function resetNowPlayingUI(){
  dom.trackTitle.textContent = 'Chưa có bài nào';
  dom.trackArtist.textContent = 'Thêm nhạc từ thư mục, dán link MP3 hoặc YouTube để bắt đầu';
  dom.sourceBadge.textContent = '— trống —';
  dom.coverImg.hidden = true; dom.vinylInitial.style.display = 'block'; dom.vinylInitial.textContent = '♪';
  dom.seekBar.value = 0; dom.timeCurrent.textContent = '0:00'; dom.timeTotal.textContent = '0:00';
}
function syncPlayButton(){
  dom.playIcon.hidden = state.isPlaying;
  dom.pauseIcon.hidden = !state.isPlaying;
  dom.vinyl.classList.toggle('spinning', state.isPlaying);
  dom.tonearm.classList.toggle('playing', state.isPlaying);
}

/* ---------- VISUALIZER ---------- */
let vizW = 0, vizH = 0, vizCtx;
function resizeVisualizer(){
  const rect = dom.visualizer.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  vizW = rect.width; vizH = rect.height;
  dom.visualizer.width = vizW * dpr; dom.visualizer.height = vizH * dpr;
  vizCtx = dom.visualizer.getContext('2d');
  vizCtx.scale(dpr, dpr);
}
window.addEventListener('resize', debounce(resizeVisualizer, 150));

function drawVisualizer(){
  if (!vizCtx) return;
  vizCtx.clearRect(0, 0, vizW, vizH);
  const cx = vizW / 2, cy = vizH / 2;
  const baseR = Math.min(vizW, vizH) * 0.30;
  const bars = 64;
  const track = getCurrentTrack();
  const useReal = analyser && track && !track.visualizerBlocked && track.type !== 'youtube';
  if (useReal) analyser.getByteFrequencyData(freqData);
  const t = performance.now() / 1000;

  for (let i = 0; i < bars; i++){
    let amp;
    if (useReal){
      const bin = Math.floor((i / bars) * freqData.length * 0.85);
      amp = freqData[bin] / 255;
    } else if (state.isPlaying){
      amp = (Math.sin(t * 3 + i * 0.4) + Math.sin(t * 1.7 + i * 0.9)) / 4 + 0.35;
    } else {
      amp = 0.04;
    }
    amp = clamp(amp, 0.03, 1);
    const angle = (i / bars) * Math.PI * 2;
    const len = 14 + amp * 46;
    const x1 = cx + Math.cos(angle) * baseR, y1 = cy + Math.sin(angle) * baseR;
    const x2 = cx + Math.cos(angle) * (baseR + len), y2 = cy + Math.sin(angle) * (baseR + len);
    vizCtx.strokeStyle = i % 2 === 0 ? 'rgba(242,169,59,0.75)' : 'rgba(63,207,180,0.55)';
    vizCtx.lineWidth = 2.4;
    vizCtx.lineCap = 'round';
    vizCtx.beginPath(); vizCtx.moveTo(x1, y1); vizCtx.lineTo(x2, y2); vizCtx.stroke();
  }
}

/* ---------- KÉO-THẢ FILE ---------- */
['dragover', 'dragenter'].forEach(evt => document.body.addEventListener(evt, (e) => { e.preventDefault(); }));
document.body.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
});

/* ---------- SIDEBAR MOBILE ---------- */
function openSidebar(){ dom.sidebar.classList.add('open'); dom.backdrop.classList.add('show'); }
function closeSidebar(){ dom.sidebar.classList.remove('open'); dom.backdrop.classList.remove('show'); }
dom.sidebarOpen.addEventListener('click', openSidebar);
dom.sidebarClose.addEventListener('click', closeSidebar);
dom.backdrop.addEventListener('click', closeSidebar);

/* ---------- PHÍM TẮT ---------- */
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.code === 'Space'){ e.preventDefault(); togglePlay(); }
  else if (e.code === 'ArrowRight'){ dom.audioEl.currentTime = Math.min((dom.audioEl.currentTime || 0) + 5, dom.audioEl.duration || 0); }
  else if (e.code === 'ArrowLeft'){ dom.audioEl.currentTime = Math.max((dom.audioEl.currentTime || 0) - 5, 0); }
  else if (e.code === 'ArrowUp'){ state.volume = clamp(state.volume + 5, 0, 100); dom.volumeBar.value = state.volume; applyVolume(); }
  else if (e.code === 'ArrowDown'){ state.volume = clamp(state.volume - 5, 0, 100); dom.volumeBar.value = state.volume; applyVolume(); }
  else if (e.key.toLowerCase() === 'n'){ playNext(true); }
  else if (e.key.toLowerCase() === 'p'){ playPrev(); }
});

/* ---------- LIÊN KẾT NÚT ---------- */
dom.pickFolderBtn.addEventListener('click', () => dom.folderInput.click());
dom.folderInput.addEventListener('change', (e) => { if (e.target.files.length) handleFiles(e.target.files); e.target.value = ''; });
dom.addUrlBtn.addEventListener('click', () => addUrlTrack(dom.urlInput.value));
dom.urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addUrlTrack(dom.urlInput.value); });
dom.playBtn.addEventListener('click', togglePlay);
dom.nextBtn.addEventListener('click', () => playNext(true));
dom.prevBtn.addEventListener('click', playPrev);
dom.clearAllBtn.addEventListener('click', clearAll);
dom.lyricsBtn.addEventListener('click', toggleLyricsView);
document.body.addEventListener('click', resumeAudioCtx, { once: true });

/* ---------- KHỞI ĐỘNG ---------- */
async function init(){
  loadSettings();
  dom.volumeBar.value = state.volume;
  dom.shuffleBtn.classList.toggle('active', state.shuffle);
  dom.repeatBtn.classList.toggle('active', state.repeat !== 'off');
  dom.repeatDot.hidden = state.repeat !== 'one';
  dom.bassBtn.classList.toggle('active', state.bassBoost);
  applyVolume();
  resizeVisualizer();

  dom.addHint.textContent = 'Đang tải danh sách nhạc đã lưu trên máy…';
  await restoreTracksFromIDB();
  rebuildOrder();
  renderPlaylist();
  if (state.tracks.length){
    dom.addHint.textContent = `Đã khôi phục ${state.tracks.length} bài từ lần trước.`;
    loadTrack(state.order[0] ?? 0, false);
  } else {
    dom.addHint.textContent = 'Kéo–thả file .mp3 vào đây cũng được.';
    resetNowPlayingUI();
  }
  requestAnimationFrame(tickProgress);

  // đồng bộ danh sách bài hát từ Google Sheet — lần đầu khi mở trang, sau đó tự lặp lại
  // để dữ liệu người dùng vừa thêm vào Sheet sớm xuất hiện trên trang mà không cần tải lại.
  syncFromSheet(false);
  setInterval(() => syncFromSheet(false), SHEET_SYNC_INTERVAL_MS);
}
init();
