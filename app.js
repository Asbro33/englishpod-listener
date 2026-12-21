(function () {
  'use strict';

  const DATA = window.ENGLISHPOD_DATA;
  const STORAGE_KEY = 'englishpod-listening-room-v1';
  const ALLOWED_RATES = [0.75, 1, 1.25, 1.5, 2];
  const SKIP_SECONDS = 15;
  const WAVE_BAR_COUNT = 88;
  const ROLE_DESCRIPTIONS = {
    dialogue: '原声对话 · 先听一遍',
    explanation: '词汇与表达精讲',
    review: '重点回顾与巩固'
  };

  if (!DATA || !Array.isArray(DATA.lessons)) {
    document.body.innerHTML = '<p style="padding:32px;font:16px sans-serif">播放清单未能载入，请确认 playlist.js 与 index.html 位于同一文件夹。</p>';
    return;
  }

  const $ = (id) => document.getElementById(id);
  const pad2 = (value) => String(value).padStart(2, '0');
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const els = {
    audio: $('audio'),
    brandHome: $('brandHome'),
    totalDuration: $('totalDuration'),
    headerDone: $('headerDone'),
    overallText: $('overallText'),
    overallBar: $('overallBar'),
    lessonList: $('lessonList'),
    nowCard: $('nowCard'),
    currentGlobal: $('currentGlobal'),
    totalGlobal: $('totalGlobal'),
    currentLessonLabel: $('currentLessonLabel'),
    currentRoleEn: $('currentRoleEn'),
    episodeTitle: $('episodeTitle'),
    currentRoleZh: $('currentRoleZh'),
    trackPosition: $('trackPosition'),
    heroDiscNum: $('heroDiscNum'),
    wave: $('wave'),
    seek: $('seek'),
    currentTime: $('currentTime'),
    durationTime: $('durationTime'),
    prevBtn: $('prevBtn'),
    backBtn: $('backBtn'),
    playBtn: $('playBtn'),
    forwardBtn: $('forwardBtn'),
    nextBtn: $('nextBtn'),
    speedGroup: $('speedGroup'),
    nextUpText: $('nextUpText'),
    autoplayState: $('autoplayState'),
    lessonTracks: $('lessonTracks'),
    pdfLesson: $('pdfLesson'),
    pdfTitle: $('pdfTitle'),
    pdfFilename: $('pdfFilename'),
    pdfLink: $('pdfLink'),
    toast: $('toast')
  };

  const lessons = DATA.lessons.map((lesson) => ({
    ...lesson,
    tracks: lesson.tracks.map((track, roleIndex) => ({
      ...track,
      roleIndex,
      lessonNumber: lesson.number,
      lessonTitle: lesson.title,
      pdf: lesson.pdf
    }))
  }));
  const tracks = lessons.flatMap((lesson) => lesson.tracks);
  tracks.forEach((track, index) => {
    track.index = index;
  });

  const totalDurationSeconds = tracks.reduce((sum, track) => sum + (Number(track.duration) || 0), 0);
  const lessonButtons = new Map();

  let currentIndex = 0;
  let currentDuration = Number(tracks[0].duration) || 0;
  let completed = new Set();
  let rate = 1;
  let finishedAll = false;
  let loadToken = 0;
  let pendingAutoplayToken = 0;
  let pendingSeekTime = 0;
  let isSeeking = false;
  let toastTimer = 0;
  let lastPersistAt = 0;

  function fileUrl(relativePath) {
    return relativePath.split('/').map(encodeURIComponent).join('/');
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
    const whole = Math.floor(seconds + 0.0001);
    const minutes = Math.floor(whole / 60);
    const remaining = whole % 60;
    return `${pad2(minutes)}:${pad2(remaining)}`;
  }

  function formatTotalDuration(seconds) {
    const totalMinutes = Math.round(seconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0) return `约 ${hours} 小时 ${minutes} 分`;
    return `约 ${minutes} 分钟`;
  }

  function lessonDuration(lesson) {
    return lesson.tracks.reduce((sum, track) => sum + (Number(track.duration) || 0), 0);
  }

  function showToast(message, isError) {
    window.clearTimeout(toastTimer);
    els.toast.textContent = message;
    els.toast.classList.toggle('is-error', Boolean(isError));
    els.toast.classList.add('is-visible');
    toastTimer = window.setTimeout(() => {
      els.toast.classList.remove('is-visible');
    }, isError ? 5200 : 3600);
  }

  function readSavedState() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch (_error) {
      return null;
    }
  }

  function persistState(force) {
    const now = Date.now();
    if (!force && now - lastPersistAt < 900) return;
    lastPersistAt = now;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        index: currentIndex,
        time: Number.isFinite(els.audio.currentTime) && !finishedAll ? els.audio.currentTime : 0,
        rate,
        completed: Array.from(completed),
        finishedAll,
        updatedAt: now
      }));
    } catch (_error) {
      // Storage can be unavailable in private or restricted file contexts. Playback still works.
    }
  }

  function restoreState() {
    const saved = readSavedState();
    if (saved) {
      const validIds = new Set(tracks.map((track) => track.id));
      if (Array.isArray(saved.completed)) {
        completed = new Set(saved.completed.filter((id) => validIds.has(id)));
      }
      if (ALLOWED_RATES.includes(Number(saved.rate))) {
        rate = Number(saved.rate);
      }
      if (Number.isInteger(saved.index) && saved.index >= 0 && saved.index < tracks.length) {
        currentIndex = saved.index;
      }
      if (saved.finishedAll === true && completed.size >= tracks.length) {
        finishedAll = true;
      }
      const savedTime = Number(saved.time);
      if (!finishedAll && Number.isFinite(savedTime) && savedTime > 0.75) {
        pendingSeekTime = savedTime;
      }
    }
    if (finishedAll) {
      currentIndex = 0;
      pendingSeekTime = 0;
    }
  }

  function buildWave() {
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < WAVE_BAR_COUNT; i += 1) {
      const bar = document.createElement('span');
      const envelope = 0.52 + 0.38 * Math.sin((i + 2) * 0.31);
      const texture = 0.5 + 0.5 * Math.abs(Math.sin(i * 1.73 + 0.6));
      const pulse = 0.5 + 0.5 * Math.abs(Math.cos(i * 0.53 + 1.1));
      const height = clamp(14 + envelope * 38 + texture * 25 + pulse * 11, 16, 95);
      bar.style.setProperty('--h', height.toFixed(1));
      bar.style.setProperty('--dur', `${(0.72 + (i % 7) * 0.095).toFixed(2)}s`);
      bar.style.setProperty('--delay', `${(-(i % 11) * 0.077).toFixed(2)}s`);
      fragment.appendChild(bar);
    }
    els.wave.replaceChildren(fragment);
  }

  function buildLessonList() {
    const fragment = document.createDocumentFragment();
    lessons.forEach((lesson) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'lesson-item';
      button.dataset.lesson = String(lesson.number);
      button.setAttribute('role', 'listitem');
      button.title = lesson.title;

      const number = document.createElement('span');
      number.className = 'lesson-number';
      number.textContent = pad2(lesson.number);
      number.setAttribute('aria-hidden', 'true');

      const info = document.createElement('span');
      info.className = 'lesson-info';
      const title = document.createElement('span');
      title.className = 'lesson-title';
      title.textContent = lesson.title;
      const meta = document.createElement('span');
      meta.className = 'lesson-meta';
      meta.textContent = `3 段 · ${formatTime(lessonDuration(lesson))}`;
      info.append(title, meta);

      const dots = document.createElement('span');
      dots.className = 'lesson-dots';
      dots.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 3; i += 1) {
        dots.appendChild(document.createElement('i'));
      }

      button.append(number, info, dots);
      button.addEventListener('click', () => openLesson(lesson.number));
      lessonButtons.set(lesson.number, button);
      fragment.appendChild(button);
    });
    els.lessonList.replaceChildren(fragment);
  }

  function renderCompletion() {
    const doneCount = completed.size;
    els.headerDone.textContent = `${doneCount} / ${tracks.length}`;
    els.overallText.textContent = `已听完 ${doneCount} / ${tracks.length} 段`;
    els.overallBar.style.width = `${(doneCount / tracks.length) * 100}%`;

    lessons.forEach((lesson) => {
      const button = lessonButtons.get(lesson.number);
      if (!button) return;
      const done = lesson.tracks.map((track) => completed.has(track.id));
      const doneInLesson = done.filter(Boolean).length;
      button.querySelectorAll('.lesson-dots i').forEach((dot, index) => {
        dot.classList.toggle('is-done', done[index]);
      });
      button.setAttribute(
        'aria-label',
        `第 ${pad2(lesson.number)} 课，${lesson.title}，共 3 段，已听完 ${doneInLesson} 段`
      );
    });

    els.lessonTracks.querySelectorAll('.track-row').forEach((row) => {
      const track = tracks[Number(row.dataset.index)];
      if (!track) return;
      row.classList.toggle('is-done', completed.has(track.id));
    });
  }

  function renderLessonTracks(lesson) {
    const fragment = document.createDocumentFragment();
    lesson.tracks.forEach((track) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'track-row';
      row.dataset.index = String(track.index);
      row.setAttribute('aria-label', `播放第 ${pad2(lesson.number)} 课，${track.roleLabel}，时长 ${formatTime(track.duration)}`);

      const step = document.createElement('span');
      step.className = 'track-step';
      step.textContent = pad2(track.roleIndex + 1);
      step.setAttribute('aria-hidden', 'true');

      const copy = document.createElement('span');
      copy.className = 'track-copy';
      const title = document.createElement('span');
      title.className = 'track-title';
      title.textContent = track.roleLabel;
      const desc = document.createElement('span');
      desc.className = 'track-desc';
      desc.textContent = ROLE_DESCRIPTIONS[track.role] || '';
      copy.append(title, desc);

      const duration = document.createElement('span');
      duration.className = 'track-time';
      duration.textContent = formatTime(track.duration);

      const marker = document.createElement('span');
      marker.className = 'track-marker';
      marker.setAttribute('aria-hidden', 'true');

      const doneIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      doneIcon.setAttribute('class', 'marker-done');
      const doneUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      doneUse.setAttribute('href', '#i-check');
      doneIcon.appendChild(doneUse);

      const equalizer = document.createElement('span');
      equalizer.className = 'marker-playing';
      for (let i = 0; i < 3; i += 1) equalizer.appendChild(document.createElement('i'));

      const nextIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      nextIcon.setAttribute('class', 'marker-next');
      const nextUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      nextUse.setAttribute('href', '#i-chevron');
      nextIcon.appendChild(nextUse);

      marker.append(doneIcon, equalizer, nextIcon);
      row.append(step, copy, duration, marker);
      row.addEventListener('click', () => onTrackRowClick(track.index));
      fragment.appendChild(row);
    });
    els.lessonTracks.replaceChildren(fragment);
  }

  function nextTrackLabel(index) {
    if (finishedAll) return '本轮已听完 · 可再听一遍';
    const next = tracks[index + 1];
    if (!next) return '本轮结束 · 可再听一遍';
    return `第 ${pad2(next.lessonNumber)} 课 · ${next.roleLabel}`;
  }

  function syncSpeedButtons() {
    els.speedGroup.querySelectorAll('button').forEach((button) => {
      const active = Number(button.dataset.rate) === rate;
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function renderTrack() {
    const track = tracks[currentIndex];
    const lessonNumber = pad2(track.lessonNumber);
    els.currentGlobal.textContent = pad2(currentIndex + 1);
    els.currentLessonLabel.textContent = `第 ${lessonNumber} 课`;
    els.currentRoleEn.textContent = track.roleEnglish;
    els.episodeTitle.textContent = track.lessonTitle;
    els.currentRoleZh.textContent = track.roleLabel;
    els.trackPosition.textContent = `本课 ${track.roleIndex + 1} / 3`;
    els.heroDiscNum.textContent = lessonNumber;
    els.nextUpText.textContent = nextTrackLabel(currentIndex);

    renderLessonTracks(tracks[currentIndex].lesson || lessons.find((lesson) => lesson.number === track.lessonNumber));
    els.lessonTracks.querySelectorAll('.track-row').forEach((row) => {
      row.classList.toggle('is-current', Number(row.dataset.index) === currentIndex);
      row.classList.toggle('is-done', completed.has(tracks[Number(row.dataset.index)].id));
      if (Number(row.dataset.index) === currentIndex) row.setAttribute('aria-current', 'true');
    });

    lessonButtons.forEach((button, number) => {
      const active = number === track.lessonNumber;
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    });

    els.pdfLesson.textContent = `LESSON ${lessonNumber} · PDF`;
    els.pdfTitle.textContent = track.lessonTitle;
    els.pdfFilename.textContent = track.pdf.name;
    els.pdfLink.href = fileUrl(track.pdf.file);
    els.pdfLink.setAttribute('aria-label', `在新标签打开第 ${lessonNumber} 课文本 PDF：${track.lessonTitle}`);

    els.audio.preservesPitch = true;
    if ('mozPreservesPitch' in els.audio) els.audio.mozPreservesPitch = true;
    if ('webkitPreservesPitch' in els.audio) els.audio.webkitPreservesPitch = true;
    els.audio.defaultPlaybackRate = rate;
    els.audio.playbackRate = rate;

    els.prevBtn.disabled = currentIndex === 0;
    els.nextBtn.disabled = currentIndex === tracks.length - 1;
    document.title = `${track.lessonTitle} · ${track.roleLabel} | Englishpod 精听播放器`;

    syncSpeedButtons();
    updateMediaSession();
    scrollActiveLessonIntoView();
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const track = tracks[currentIndex];
    try {
      if (typeof window.MediaMetadata === 'function') {
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: `${track.roleLabel} · ${track.lessonTitle}`,
          artist: 'EnglishPod',
          album: `精听播放器 · 第 ${pad2(track.lessonNumber)} 课`,
          artwork: []
        });
      }
      navigator.mediaSession.playbackState = els.audio.paused ? 'paused' : 'playing';
    } catch (_error) {
      // Media Session is optional; ignore browsers that expose only part of the API.
    }
  }

  function scrollActiveLessonIntoView() {
    const button = lessonButtons.get(tracks[currentIndex].lessonNumber);
    if (!button) return;
    window.requestAnimationFrame(() => {
      const top = button.offsetTop;
      const bottom = top + button.offsetHeight;
      const viewTop = els.lessonList.scrollTop;
      const viewBottom = viewTop + els.lessonList.clientHeight;
      const behavior = reducedMotion.matches ? 'auto' : 'smooth';
      if (top < viewTop + 8) {
        els.lessonList.scrollTo({ top: Math.max(0, top - 12), behavior });
      } else if (bottom > viewBottom - 8) {
        els.lessonList.scrollTo({ top: bottom - els.lessonList.clientHeight + 12, behavior });
      }
    });
  }

  function updateWave(progress) {
    const bars = els.wave.children;
    const playedCount = Math.round((progress / 100) * bars.length);
    for (let i = 0; i < bars.length; i += 1) {
      bars[i].classList.toggle('is-played', i < playedCount);
    }
  }

  function updateProgressUI(time, duration) {
    const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const safeTime = safeDuration > 0 ? clamp(time, 0, safeDuration) : 0;
    const percent = safeDuration > 0 ? clamp((safeTime / safeDuration) * 100, 0, 100) : 0;
    els.seek.value = percent.toFixed(2);
    els.seek.style.setProperty('--seek', `${percent.toFixed(2)}%`);
    els.currentTime.textContent = formatTime(safeTime);
    els.durationTime.textContent = formatTime(safeDuration);
    els.seek.setAttribute('aria-valuetext', `${formatTime(safeTime)} / ${formatTime(safeDuration)}`);
    updateWave(percent);
  }

  function syncPlayButton() {
    let label = '播放';
    if (finishedAll) label = '再听一轮';
    else if (!els.audio.paused && !els.audio.ended) label = '暂停';
    else if (els.audio.currentTime > 0.5) label = '继续播放';
    else if (completed.size === 0 && currentIndex === 0) label = '开始连续播放';
    els.playBtn.setAttribute('aria-label', label);
    els.playBtn.title = label;
  }

  function setPlayingUI(playing) {
    document.body.classList.toggle('is-playing', Boolean(playing));
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
      } catch (_error) {
        // Optional API.
      }
    }
    syncPlayButton();
  }

  function setAutoplayState(message, isError) {
    const textNode = els.autoplayState.querySelector('span');
    if (textNode) textNode.textContent = message;
    els.autoplayState.classList.toggle('is-error', Boolean(isError));
  }

  function handlePlaybackError(error) {
    if (error && error.name === 'AbortError') return;
    if (error && error.name === 'NotAllowedError') {
      document.body.classList.remove('is-playing');
      syncPlayButton();
      showToast('浏览器暂停了自动发声，请点击中央的播放按钮继续。');
      return;
    }
    setAutoplayState('音频读取失败 · 请检查文件是否完整', true);
    document.body.classList.remove('is-playing', 'is-loading');
    syncPlayButton();
    showToast(`无法播放「${tracks[currentIndex].roleLabel}」，请检查音频文件是否可访问。`, true);
  }

  async function requestPlay(token) {
    try {
      await els.audio.play();
    } catch (error) {
      if (token !== undefined && token !== loadToken) return;
      handlePlaybackError(error);
    }
  }

  function loadTrack(index, options) {
    if (index < 0 || index >= tracks.length) return;
    const opts = options || {};
    const autoplay = Boolean(opts.autoplay);
    const startAt = Number.isFinite(opts.time) ? clamp(opts.time, 0, Number(tracks[index].duration) || 0) : 0;

    currentIndex = index;
    finishedAll = false;
    pendingSeekTime = startAt;
    pendingAutoplayToken = autoplay ? ++loadToken : 0;
    if (!autoplay) loadToken += 1;
    const token = loadToken;
    currentDuration = Number(tracks[index].duration) || 0;
    isSeeking = false;

    document.body.classList.remove('is-playing', 'is-finished', 'is-loading');
    els.nowCard.classList.add('is-swapping');
    window.setTimeout(() => els.nowCard.classList.remove('is-swapping'), 130);
    setAutoplayState('每段播完自动进入下一段', false);
    renderTrack();
    updateProgressUI(startAt, currentDuration);
    syncPlayButton();

    els.audio.pause();
    els.audio.src = fileUrl(tracks[index].file);
    els.audio.load();
    els.audio.defaultPlaybackRate = rate;
    els.audio.playbackRate = rate;

    if (autoplay) pendingAutoplayToken = token;
    if (!opts.skipPersist) persistState(true);
  }

  function playFromUserGesture() {
    const token = loadToken;
    return requestPlay(token);
  }

  function togglePlay() {
    if (finishedAll) {
      loadTrack(0, { autoplay: true, time: 0 });
      return;
    }
    if (els.audio.error) {
      loadTrack(currentIndex, { autoplay: true, time: els.audio.currentTime || 0 });
      return;
    }
    if (els.audio.paused || els.audio.ended) {
      if (els.audio.ended) {
        loadTrack(currentIndex, { autoplay: true, time: 0 });
      } else {
        playFromUserGesture();
      }
    } else {
      els.audio.pause();
    }
  }

  function onTrackRowClick(index) {
    if (index === currentIndex && !finishedAll) {
      togglePlay();
    } else {
      loadTrack(index, { autoplay: true, time: 0 });
    }
  }

  function openLesson(number) {
    const lesson = lessons.find((entry) => entry.number === number);
    if (!lesson) return;
    const target = lesson.tracks.find((track) => !completed.has(track.id)) || lesson.tracks[0];
    if (target.index === currentIndex && !finishedAll) {
      togglePlay();
    } else {
      loadTrack(target.index, { autoplay: true, time: 0 });
    }
  }

  function stepTrack(direction) {
    const target = currentIndex + direction;
    if (target < 0 || target >= tracks.length) return;
    loadTrack(target, { autoplay: true, time: 0 });
  }

  function seekBy(seconds) {
    if (!Number.isFinite(els.audio.duration) || els.audio.duration <= 0) return;
    const target = clamp(els.audio.currentTime + seconds, 0, Math.max(0, els.audio.duration - 0.04));
    els.audio.currentTime = target;
    updateProgressUI(target, els.audio.duration);
  }

  function setRate(nextRate) {
    if (!ALLOWED_RATES.includes(nextRate)) return;
    rate = nextRate;
    els.audio.defaultPlaybackRate = rate;
    els.audio.playbackRate = rate;
    syncSpeedButtons();
    persistState(true);
    showToast(`播放速度已调整为 ${rate}×`);
  }

  function adjustRate(direction) {
    const index = ALLOWED_RATES.indexOf(rate);
    const next = ALLOWED_RATES[clamp(index + direction, 0, ALLOWED_RATES.length - 1)];
    if (next !== rate) setRate(next);
  }

  function commitSeek() {
    if (!Number.isFinite(els.audio.duration) || els.audio.duration <= 0) return;
    const target = clamp(
      (Number(els.seek.value) / 100) * els.audio.duration,
      0,
      Math.max(0, els.audio.duration - 0.04)
    );
    els.audio.currentTime = target;
    isSeeking = false;
    updateProgressUI(target, els.audio.duration);
    persistState(true);
  }

  function onEnded() {
    const finishedTrack = tracks[currentIndex];
    completed.add(finishedTrack.id);
    renderCompletion();
    setPlayingUI(false);

    if (currentIndex < tracks.length - 1) {
      persistState(true);
      loadTrack(currentIndex + 1, { autoplay: true, time: 0 });
      return;
    }

    finishedAll = true;
    document.body.classList.add('is-finished');
    document.body.classList.remove('is-playing', 'is-loading');
    els.nextUpText.textContent = nextTrackLabel(currentIndex);
    setAutoplayState('1–30 课已全部听完 · 共 90 段', false);
    syncPlayButton();
    persistState(true);
    showToast('太棒了，1–30 课共 90 段音频已全部听完。');
  }

  function bindEvents() {
    els.playBtn.addEventListener('click', togglePlay);
    els.prevBtn.addEventListener('click', () => stepTrack(-1));
    els.nextBtn.addEventListener('click', () => stepTrack(1));
    els.backBtn.addEventListener('click', () => seekBy(-SKIP_SECONDS));
    els.forwardBtn.addEventListener('click', () => seekBy(SKIP_SECONDS));
    els.brandHome.addEventListener('click', (event) => {
      event.preventDefault();
      if (currentIndex === 0 && !finishedAll) {
        window.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
      } else {
        loadTrack(0, { autoplay: true, time: 0 });
      }
    });

    els.speedGroup.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-rate]');
      if (button) setRate(Number(button.dataset.rate));
    });

    els.seek.addEventListener('pointerdown', () => {
      isSeeking = true;
    });
    els.seek.addEventListener('input', () => {
      isSeeking = true;
      const duration = Number.isFinite(els.audio.duration) ? els.audio.duration : currentDuration;
      updateProgressUI((Number(els.seek.value) / 100) * duration, duration);
    });
    els.seek.addEventListener('change', commitSeek);
    els.seek.addEventListener('pointercancel', () => {
      isSeeking = false;
      updateProgressUI(els.audio.currentTime, els.audio.duration || currentDuration);
    });

    els.audio.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(els.audio.duration) && els.audio.duration > 0) {
        currentDuration = els.audio.duration;
      }
      if (pendingSeekTime > 0 && pendingSeekTime < currentDuration - 0.8) {
        els.audio.currentTime = pendingSeekTime;
      }
      pendingSeekTime = 0;
      updateProgressUI(els.audio.currentTime, currentDuration);
      syncPlayButton();
    });

    els.audio.addEventListener('durationchange', () => {
      if (Number.isFinite(els.audio.duration) && els.audio.duration > 0) {
        currentDuration = els.audio.duration;
        if (!isSeeking) updateProgressUI(els.audio.currentTime, currentDuration);
      }
    });

    els.audio.addEventListener('timeupdate', () => {
      if (!isSeeking) {
        updateProgressUI(els.audio.currentTime, Number.isFinite(els.audio.duration) ? els.audio.duration : currentDuration);
      }
      syncPlayButton();
      persistState(false);
    });

    els.audio.addEventListener('play', () => {
      setPlayingUI(true);
    });
    els.audio.addEventListener('playing', () => {
      document.body.classList.remove('is-loading');
      setPlayingUI(true);
      if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function') {
        try {
          const duration = Number.isFinite(els.audio.duration) ? els.audio.duration : currentDuration;
          if (duration > 0 && els.audio.currentTime <= duration) {
            navigator.mediaSession.setPositionState({ duration, playbackRate: els.audio.playbackRate, position: els.audio.currentTime });
          }
        } catch (_error) {
          // Position state is optional.
        }
      }
    });
    els.audio.addEventListener('canplay', () => {
      document.body.classList.remove('is-loading');
    });
    els.audio.addEventListener('waiting', () => {
      document.body.classList.add('is-loading');
    });
    els.audio.addEventListener('pause', () => {
      if (!els.audio.ended) setPlayingUI(false);
      persistState(false);
    });
    els.audio.addEventListener('ended', onEnded);
    els.audio.addEventListener('error', () => {
      if (!els.audio.getAttribute('src')) return;
      handlePlaybackError(els.audio.error || new Error('Audio load failed'));
    });
    els.audio.addEventListener('ratechange', () => {
      if (Math.abs(els.audio.playbackRate - rate) > 0.001) {
        els.audio.playbackRate = rate;
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        seekBy(-5);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        seekBy(5);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        adjustRate(1);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        adjustRate(-1);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') persistState(true);
    });
    window.addEventListener('pagehide', () => persistState(true));
    window.addEventListener('beforeunload', () => persistState(true));
  }

  function bindMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const handlers = {
      play: () => { if (els.audio.paused) playFromUserGesture(); },
      pause: () => { if (!els.audio.paused) els.audio.pause(); },
      previoustrack: () => stepTrack(-1),
      nexttrack: () => stepTrack(1),
      seekbackward: (details) => seekBy(-(details && details.seekOffset ? details.seekOffset : SKIP_SECONDS)),
      seekforward: (details) => seekBy(details && details.seekOffset ? details.seekOffset : SKIP_SECONDS),
      seekto: (details) => {
        if (details && Number.isFinite(details.seekTime)) {
          els.audio.currentTime = clamp(details.seekTime, 0, Math.max(0, els.audio.duration - 0.04));
        }
      }
    };
    Object.entries(handlers).forEach(([action, handler]) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (_error) {
        // Some actions are not supported by every browser.
      }
    });
  }

  function updateInitialPlaybackIfNeeded() {
    if (!pendingAutoplayToken) return;
    if (pendingAutoplayToken !== loadToken) return;
    pendingAutoplayToken = 0;
    requestPlay(loadToken);
  }

  function boot() {
    els.totalGlobal.textContent = String(tracks.length);
    els.totalDuration.textContent = formatTotalDuration(totalDurationSeconds);

    restoreState();
    buildWave();
    buildLessonList();
    bindEvents();
    bindMediaSession();

    renderCompletion();
    currentDuration = Number(tracks[currentIndex].duration) || 0;
    pendingAutoplayToken = 0;

    // Start loading metadata without making sound; the first click grants playback permission.
    const restoredAsFinished = finishedAll;
    const restoredPosition = pendingSeekTime;
    loadTrack(currentIndex, { autoplay: false, time: restoredPosition, skipPersist: true });
    if (restoredAsFinished) {
      finishedAll = true;
      document.body.classList.add('is-finished');
      renderTrack();
      updateProgressUI(0, currentDuration);
      setAutoplayState('1–30 课已全部听完 · 共 90 段', false);
      syncPlayButton();
    }

    els.audio.addEventListener('loadedmetadata', updateInitialPlaybackIfNeeded);
    if (els.audio.readyState >= 1) updateInitialPlaybackIfNeeded();
  }

  boot();
})();
