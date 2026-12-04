(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const canvas = $("#game-canvas");
  const ctx = canvas.getContext("2d");
  const scene = $("#scene");
  const fileInput = $("#file-input");
  const pickerPrompt = $("#file-picker-prompt");
  const loadedChip = $("#loaded-file-chip");
  const gameMessageBox = $("#game-message");
  const gameMessage = $("#game-message-text");
  const anotherButton = $("#another-button");
  const dropOverlay = $("#drop-overlay");
  const savedFilesElement = $("#saved-files");
  const savedCount = $("#saved-count");
  const toast = $("#toast");

  const GRAVITY = 980;
  const LAUNCH_POWER = 7.4;
  const MAX_PULL = 112;
  const PROJECTILE_RADIUS = 24;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let width = 0;
  let height = 0;
  let groundY = 0;
  let sling = { x: 0, y: 0 };
  let rest = { x: 0, y: 0 };
  let target = { x: 0, rimY: 0, width: 126, height: 80 };
  let currentFile = null;
  let phase = "empty";
  let projectile = null;
  let activePointer = null;
  let shotId = 0;
  let lastTime = performance.now();
  let elapsed = 0;
  let trail = [];
  let particles = [];
  let targetPulse = 0;
  let predictedHit = false;
  let savedRecords = [];
  let memoryStorage = false;
  let toastTimer;
  let soundEnabled = true;
  let audioContext;

  try {
    soundEnabled = localStorage.getItem("fling-sound") !== "off";
  } catch (_) {}

  const fileColors = {
    PDF: "#ef6a4b", DOC: "#5d83cf", DOCX: "#5d83cf", TXT: "#8b9a7d",
    JPG: "#ae7bc1", JPEG: "#ae7bc1", PNG: "#ae7bc1", GIF: "#ae7bc1",
    ZIP: "#d39a3c", RAR: "#d39a3c", CSV: "#64a279", XLS: "#64a279",
    XLSX: "#64a279", MP3: "#db7b92", WAV: "#db7b92", MP4: "#697baf",
    MOV: "#697baf", JS: "#d6ad42", HTML: "#ef6a4b", CSS: "#5d83cf"
  };

  function extensionOf(name) {
    const parts = name.split(".");
    return parts.length > 1 ? parts.pop().slice(0, 4).toUpperCase() : "FILE";
  }

  function formatBytes(bytes) {
    if (bytes === 0) return "0 KB";
    const units = ["B", "KB", "MB", "GB"];
    const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const value = bytes / Math.pow(1024, index);
    return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
  }

  function showToast(message) {
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add("visible");
    toastTimer = setTimeout(() => toast.classList.remove("visible"), 2800);
  }

  function updateSoundButton() {
    $("#sound-button").setAttribute("aria-pressed", String(soundEnabled));
    $("#sound-button").setAttribute("aria-label", soundEnabled ? "Mute sound" : "Turn sound on");
  }

  function getAudioContext() {
    if (!audioContext) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) audioContext = new AudioContext();
    }
    if (audioContext?.state === "suspended") audioContext.resume();
    return audioContext;
  }

  function tone(frequency, duration, type = "sine", volume = 0.045, delay = 0, endFrequency) {
    if (!soundEnabled) return;
    const audio = getAudioContext();
    if (!audio) return;
    const start = audio.currentTime + delay;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    if (endFrequency) oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain);
    gain.connect(audio.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.02);
  }

  function playSound(name) {
    if (name === "launch") {
      tone(190, 0.24, "triangle", 0.06, 0, 520);
      tone(110, 0.15, "sine", 0.035, 0, 70);
    } else if (name === "bounce") {
      tone(105, 0.09, "sine", 0.025, 0, 65);
    } else if (name === "success") {
      tone(523.25, 0.18, "sine", 0.045);
      tone(659.25, 0.2, "sine", 0.045, 0.1);
      tone(783.99, 0.4, "sine", 0.05, 0.2);
    } else if (name === "miss") {
      tone(190, 0.22, "triangle", 0.025, 0, 125);
    }
  }

  let dbPromise;
  function openDatabase() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return reject(new Error("IndexedDB unavailable"));
      const request = indexedDB.open("fling-files", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }

  async function databaseGetAll() {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const request = db.transaction("files", "readonly").objectStore("files").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function databasePut(record) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("files", "readwrite");
      transaction.objectStore("files").put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function databaseDelete(id) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("files", "readwrite");
      transaction.objectStore("files").delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function loadSavedFiles() {
    try {
      savedRecords = (await databaseGetAll()).sort((a, b) => b.savedAt - a.savedAt);
    } catch (_) {
      memoryStorage = true;
      savedRecords = [];
    }
    renderSavedFiles();
  }

  function makeFileIcon(extension) {
    const badge = document.createElement("span");
    badge.className = "file-type-badge";
    badge.textContent = extension;
    const color = fileColors[extension] || "#ef6a4b";
    badge.style.background = `${color}25`;
    badge.style.color = color;
    return badge;
  }

  function renderSavedFiles() {
    savedFilesElement.replaceChildren();
    savedCount.textContent = savedRecords.length;
    if (!savedRecords.length) {
      const empty = document.createElement("div");
      empty.className = "empty-saved";
      empty.id = "empty-saved";
      const arrow = document.createElement("span");
      arrow.className = "empty-saved-icon";
      arrow.textContent = "↙";
      const text = document.createElement("span");
      text.textContent = "No landings yet.";
      empty.append(arrow, text);
      savedFilesElement.append(empty);
      return;
    }

    savedRecords.forEach((record) => {
      const card = document.createElement("article");
      card.className = "saved-file";
      const extension = extensionOf(record.name);
      const icon = makeFileIcon(extension);
      const info = document.createElement("div");
      info.className = "saved-file-info";
      const name = document.createElement("strong");
      name.textContent = record.name;
      name.title = record.name;
      const size = document.createElement("span");
      size.textContent = `${formatBytes(record.size)} · SAVED`;
      info.append(name, size);

      const actions = document.createElement("div");
      actions.className = "saved-file-actions";
      const download = document.createElement("button");
      download.setAttribute("aria-label", `Download ${record.name}`);
      download.title = "Download file";
      download.innerHTML = '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3v9m-3-3 3 3 3-3M4 13v3h12v-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      download.addEventListener("click", () => downloadRecord(record));
      const remove = document.createElement("button");
      remove.setAttribute("aria-label", `Remove ${record.name}`);
      remove.title = "Remove saved file";
      remove.innerHTML = '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 6h12M8 3h4l1 3H7l1-3Zm-2 3 1 11h6l1-11M9 9v5m2-5v5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      remove.addEventListener("click", () => removeRecord(record.id));
      actions.append(download, remove);
      card.append(icon, info, actions);
      savedFilesElement.append(card);
    });
  }

  function downloadRecord(record) {
    const url = URL.createObjectURL(record.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = record.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast(`Downloading ${record.name}`);
  }

  async function removeRecord(id) {
    try {
      if (!memoryStorage) await databaseDelete(id);
      savedRecords = savedRecords.filter((record) => record.id !== id);
      renderSavedFiles();
      showToast("File removed from your saved landings");
    } catch (_) {
      showToast("Couldn’t remove that file. Please try again.");
    }
  }

  function setMessage(message) {
    gameMessage.textContent = message;
  }

  function resizeCanvas() {
    const rect = scene.getBoundingClientRect();
    const oldWidth = width;
    width = rect.width;
    height = rect.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const mobile = width < 640;
    groundY = height * (mobile ? 0.8 : 0.81);
    sling = { x: width * (mobile ? 0.23 : 0.2), y: groundY - (mobile ? 77 : 93) };
    rest = { x: sling.x - 3, y: sling.y - 43 };
    target = {
      x: width * (mobile ? 0.75 : 0.72),
      rimY: groundY - (mobile ? 91 : 106),
      width: mobile ? 98 : 126,
      height: mobile ? 65 : 80
    };

    if (projectile && phase !== "flying" && phase !== "missed") {
      if (phase === "dragging") {
        const pull = projectile.pullRatio || 0;
        projectile.x = rest.x - MAX_PULL * pull;
        projectile.y = rest.y + MAX_PULL * pull * 0.55;
      } else if (phase === "ready") {
        Object.assign(projectile, rest);
      } else if (phase === "success") {
        projectile.x = target.x;
        projectile.y = target.rimY + 24;
      }
    } else if (projectile && oldWidth) {
      projectile.x *= width / oldWidth;
    }
  }

  function resetProjectile() {
    if (!currentFile) return;
    phase = "ready";
    projectile = { x: rest.x, y: rest.y, vx: 0, vy: 0, rotation: 0, bounces: 0, pullRatio: 0 };
    trail = [];
    activePointer = null;
    canvas.classList.add("armed");
    canvas.classList.remove("aiming");
    anotherButton.hidden = true;
    gameMessageBox.hidden = false;
    setMessage("Drag the file back · Aim for the box · Release");
  }

  function setFile(file) {
    if (!file) return;
    if (phase === "flying" || phase === "missed") {
      showToast("Let this file land before loading another.");
      return;
    }
    shotId++;
    currentFile = file;
    const extension = extensionOf(file.name);
    $("#loaded-file-name").textContent = file.name;
    $("#loaded-file-name").title = file.name;
    $("#loaded-file-size").textContent = `${formatBytes(file.size)} · loaded`;
    const badge = $("#file-type-badge");
    badge.textContent = extension;
    const color = fileColors[extension] || "#ef6a4b";
    badge.style.background = `${color}25`;
    badge.style.color = color;
    pickerPrompt.hidden = true;
    loadedChip.hidden = true;
    resetProjectile();
    tone(390, 0.08, "sine", 0.025, 0, 510);
  }

  function clearFile() {
    shotId++;
    currentFile = null;
    projectile = null;
    phase = "empty";
    trail = [];
    activePointer = null;
    loadedChip.hidden = true;
    pickerPrompt.hidden = false;
    anotherButton.hidden = true;
    gameMessageBox.hidden = true;
    canvas.classList.remove("armed", "aiming");
    setMessage("Choose or drop a file to start playing");
  }

  function canvasPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function beginAim(event) {
    if (!currentFile || !projectile) {
      if (phase === "empty") fileInput.click();
      return;
    }
    if (phase === "success") return;
    if (phase !== "ready" && phase !== "dragging") return;
    const point = canvasPoint(event);
    if (Math.hypot(point.x - projectile.x, point.y - projectile.y) > 48) return;
    event.preventDefault();
    activePointer = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    phase = "dragging";
    canvas.classList.add("aiming");
    canvas.classList.remove("armed");
    setMessage("Pull farther for more power · Follow the dotted arc");
    moveAim(event);
  }

  function moveAim(event) {
    if (phase !== "dragging" || event.pointerId !== activePointer) return;
    const point = canvasPoint(event);
    let dx = point.x - rest.x;
    let dy = point.y - rest.y;
    const distance = Math.hypot(dx, dy);
    if (distance > MAX_PULL) {
      dx *= MAX_PULL / distance;
      dy *= MAX_PULL / distance;
    }
    projectile.x = rest.x + dx;
    projectile.y = rest.y + dy;
    projectile.pullRatio = Math.min(distance / MAX_PULL, 1);
  }

  function endAim(event) {
    if (phase !== "dragging" || event.pointerId !== activePointer) return;
    const vx = (rest.x - projectile.x) * LAUNCH_POWER;
    const vy = (rest.y - projectile.y) * LAUNCH_POWER;
    activePointer = null;
    canvas.classList.remove("aiming");
    if (Math.hypot(vx, vy) < 90 || vx <= 0) {
      resetProjectile();
      return;
    }
    phase = "flying";
    projectile.x = rest.x;
    projectile.y = rest.y;
    projectile.vx = vx;
    projectile.vy = vy;
    projectile.bounces = 0;
    projectile.rotation = 0;
    trail = [];
    shotId++;
    setMessage(`${currentFile.name} is airborne…`);
    playSound("launch");
  }

  function missShot(message = "Not quite — adjust your angle and try again") {
    if (phase !== "flying") return;
    phase = "missed";
    setMessage(message);
    playSound("miss");
    const thisShot = shotId;
    setTimeout(() => {
      if (phase === "missed" && shotId === thisShot) resetProjectile();
    }, 950);
  }

  function successShot() {
    if (phase !== "flying") return;
    phase = "success";
    projectile.x = target.x;
    projectile.y = target.rimY + 23;
    projectile.vx = 0;
    projectile.vy = 0;
    targetPulse = 1;
    trail = [];
    setMessage(`Bullseye! ${currentFile.name} is safe and sound.`);
    loadedChip.hidden = false;
    anotherButton.hidden = false;
    canvas.classList.remove("armed", "aiming");
    burstConfetti(target.x, target.rimY - 10);
    playSound("success");

    const record = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: currentFile.name,
      size: currentFile.size,
      type: currentFile.type,
      lastModified: currentFile.lastModified,
      savedAt: Date.now(),
      blob: currentFile
    };
    savedRecords.unshift(record);
    renderSavedFiles();
    if (!memoryStorage) {
      databasePut(record).catch(() => {
        memoryStorage = true;
        showToast("Saved for this session. Browser storage is unavailable.");
      });
    }
  }

  function burstConfetti(x, y) {
    const colors = ["#f26a3d", "#d9ef9b", "#fffdf4", "#6f8c65", "#f4bd4f"];
    const count = reducedMotion ? 12 : 55;
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 90 + Math.random() * 260;
      particles.push({
        x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 150,
        life: 0.8 + Math.random() * 1.1, maxLife: 1.9,
        size: 3 + Math.random() * 5, color: colors[i % colors.length],
        rotation: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 12
      });
    }
  }

  function updatePhysics(dt) {
    elapsed += dt;
    targetPulse = Math.max(0, targetPulse - dt * 2.6);

    particles.forEach((particle) => {
      particle.vy += 500 * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.vx *= Math.pow(0.985, dt * 60);
      particle.rotation += particle.spin * dt;
      particle.life -= dt;
    });
    particles = particles.filter((particle) => particle.life > 0 && particle.y < height + 30);

    if (!projectile || (phase !== "flying" && phase !== "missed")) return;
    if (phase === "missed") return;

    const previousY = projectile.y;
    projectile.vy += GRAVITY * dt;
    projectile.x += projectile.vx * dt;
    projectile.y += projectile.vy * dt;
    projectile.rotation += dt * Math.min(7, Math.abs(projectile.vx) / 100);

    trail.push({ x: projectile.x, y: projectile.y, life: 1 });
    if (trail.length > 34) trail.shift();
    trail.forEach((point) => { point.life -= dt * 1.3; });

    if (projectile.vy > 0 && previousY < target.rimY && projectile.y >= target.rimY) {
      const denominator = projectile.y - previousY || 1;
      const crossing = (target.rimY - previousY) / denominator;
      const previousX = projectile.x - projectile.vx * dt;
      const crossingX = previousX + (projectile.x - previousX) * crossing;
      if (Math.abs(crossingX - target.x) < target.width * 0.37) {
        successShot();
        return;
      }
    }

    if (projectile.vy > 0 && Math.abs(projectile.y - target.rimY) < PROJECTILE_RADIUS + 6) {
      for (const side of [-1, 1]) {
        const rimX = target.x + side * target.width * 0.47;
        const dx = projectile.x - rimX;
        const dy = projectile.y - target.rimY;
        const distance = Math.hypot(dx, dy);
        if (distance < PROJECTILE_RADIUS + 5 && distance > 0) {
          const nx = dx / distance;
          const ny = dy / distance;
          const dot = projectile.vx * nx + projectile.vy * ny;
          if (dot < 0) {
            projectile.x = rimX + nx * (PROJECTILE_RADIUS + 5);
            projectile.y = target.rimY + ny * (PROJECTILE_RADIUS + 5);
            projectile.vx = (projectile.vx - 2 * dot * nx) * 0.5;
            projectile.vy = (projectile.vy - 2 * dot * ny) * 0.5;
            playSound("bounce");
          }
        }
      }
    }

    if (projectile.y + PROJECTILE_RADIUS >= groundY) {
      projectile.y = groundY - PROJECTILE_RADIUS;
      if (projectile.bounces < 2 && Math.abs(projectile.vy) > 145) {
        projectile.vy *= -0.43;
        projectile.vx *= 0.7;
        projectile.bounces++;
        playSound("bounce");
      } else {
        missShot(projectile.bounces ? "Good bounce! A little more aim this time" : "Just short! Pull back farther for more power");
      }
    } else if (projectile.x > width + 100 || projectile.x < -100 || projectile.y > height + 80) {
      missShot("A little too much power — try a softer throw");
    }
  }

  function roundedRect(x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawCloud(x, y, scale, alpha = 0.65) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.fillStyle = `rgba(255, 254, 248, ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(-24, 3, 26, 11, 0, 0, Math.PI * 2);
    ctx.ellipse(0, 0, 32, 15, 0, 0, Math.PI * 2);
    ctx.ellipse(20, 4, 25, 10, 0, 0, Math.PI * 2);
    ctx.ellipse(-4, -10, 18, 15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawBackground() {
    ctx.fillStyle = "#eef0e5";
    ctx.fillRect(0, 0, width, height);

    const sunX = width * 0.84;
    const sunY = height * 0.25;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 100);
    sunGlow.addColorStop(0, "rgba(250, 229, 166, .48)");
    sunGlow.addColorStop(1, "rgba(250, 229, 166, 0)");
    ctx.fillStyle = sunGlow;
    ctx.fillRect(sunX - 110, sunY - 110, 220, 220);
    ctx.fillStyle = "rgba(247, 221, 148, .55)";
    ctx.beginPath();
    ctx.arc(sunX, sunY, 28, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(103, 124, 96, .12)";
    ctx.lineWidth = 1;
    for (let x = 32; x < width; x += 48) {
      for (let y = 25; y < groundY - 40; y += 48) {
        ctx.beginPath();
        ctx.moveTo(x - 2, y); ctx.lineTo(x + 2, y);
        ctx.moveTo(x, y - 2); ctx.lineTo(x, y + 2);
        ctx.stroke();
      }
    }

    const drift = reducedMotion ? 0 : Math.sin(elapsed * 0.08) * 8;
    drawCloud(width * 0.42 + drift, height * 0.19, 0.8, 0.65);
    drawCloud(width * 0.67 + drift * 0.5, height * 0.37, 0.55, 0.48);
    drawCloud(width * 0.08 - drift * 0.3, height * 0.43, 0.6, 0.4);

    ctx.fillStyle = "#e3e8d7";
    ctx.beginPath();
    ctx.moveTo(0, groundY);
    ctx.lineTo(0, groundY - 60);
    ctx.bezierCurveTo(width * 0.12, groundY - 115, width * 0.23, groundY - 45, width * 0.34, groundY - 65);
    ctx.bezierCurveTo(width * 0.5, groundY - 100, width * 0.61, groundY - 35, width * 0.75, groundY - 57);
    ctx.bezierCurveTo(width * 0.87, groundY - 88, width * 0.94, groundY - 52, width, groundY - 74);
    ctx.lineTo(width, groundY);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#dce4cc";
    ctx.fillRect(0, groundY, width, height - groundY);
    ctx.fillStyle = "#c8d6b4";
    ctx.fillRect(0, groundY, width, 2);

    ctx.strokeStyle = "#a9bd93";
    ctx.lineWidth = 1.2;
    for (let x = 16; x < width; x += 37) {
      const variation = Math.sin(x * 2.31) * 3;
      ctx.beginPath();
      ctx.moveTo(x, groundY + 1);
      ctx.lineTo(x - 3, groundY - 5 - variation);
      ctx.moveTo(x, groundY + 1);
      ctx.lineTo(x + 4, groundY - 7 + variation);
      ctx.stroke();
    }

    ctx.strokeStyle = "rgba(93, 117, 78, .18)";
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(sling.x, groundY + 13); ctx.lineTo(target.x, groundY + 13);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function drawTargetBack() {
    const pulse = targetPulse > 0 ? Math.sin(targetPulse * Math.PI * 4) * targetPulse * 3 : 0;
    const x = target.x;
    const y = target.rimY + pulse;
    const w = target.width;
    ctx.save();
    ctx.fillStyle = "rgba(64, 80, 52, .14)";
    ctx.beginPath();
    ctx.ellipse(x + 5, groundY + 5, w * 0.58, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(255, 254, 249, .88)";
    roundedRect(x - 42, y - 48, 84, 24, 12);
    ctx.fill();
    ctx.strokeStyle = "rgba(91, 111, 80, .2)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#607359";
    ctx.font = "500 8px 'DM Mono', monospace";
    ctx.textAlign = "center";
    ctx.fillText("DROP ZONE", x, y - 33);
    ctx.beginPath();
    ctx.moveTo(x, y - 24); ctx.lineTo(x, y - 15);
    ctx.strokeStyle = "rgba(91, 111, 80, .45)";
    ctx.stroke();

    ctx.fillStyle = "#344d3b";
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y);
    ctx.lineTo(x - w * 0.38, y + target.height);
    ctx.lineTo(x + w * 0.38, y + target.height);
    ctx.lineTo(x + w / 2, y);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#1d3024";
    ctx.beginPath();
    ctx.ellipse(x, y, w / 2, 15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#82976c";
    ctx.beginPath();
    ctx.ellipse(x, y + 1, w * 0.4, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#2b4030";
    ctx.beginPath();
    ctx.ellipse(x, y + 2, w * 0.34, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawTargetFront() {
    const pulse = targetPulse > 0 ? Math.sin(targetPulse * Math.PI * 4) * targetPulse * 3 : 0;
    const x = target.x;
    const y = target.rimY + pulse;
    const w = target.width;
    ctx.save();
    const gradient = ctx.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
    gradient.addColorStop(0, "#2b4332");
    gradient.addColorStop(0.55, "#385440");
    gradient.addColorStop(1, "#243c2c");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y + 2);
    ctx.lineTo(x - w * 0.38, y + target.height);
    ctx.quadraticCurveTo(x, y + target.height + 7, x + w * 0.38, y + target.height);
    ctx.lineTo(x + w / 2, y + 2);
    ctx.quadraticCurveTo(x, y + 20, x - w / 2, y + 2);
    ctx.fill();
    ctx.strokeStyle = "#587055";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(x, y + 2, w / 2, 14, 0, 0, Math.PI);
    ctx.stroke();

    ctx.fillStyle = "#d9ef9b";
    ctx.beginPath();
    ctx.arc(x, y + target.height * 0.52, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#344d3b";
    ctx.lineWidth = 1.7;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(x - 4, y + target.height * 0.52);
    ctx.lineTo(x - 1, y + target.height * 0.52 + 3);
    ctx.lineTo(x + 5, y + target.height * 0.52 - 4);
    ctx.stroke();
    ctx.restore();
  }

  function drawSlingBack() {
    const baseY = sling.y + 76;
    ctx.save();
    ctx.fillStyle = "rgba(72, 83, 58, .13)";
    ctx.beginPath();
    ctx.ellipse(sling.x, baseY + 3, 48, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineCap = "round";
    ctx.strokeStyle = "#795137";
    ctx.lineWidth = 13;
    ctx.beginPath();
    ctx.moveTo(sling.x + 2, sling.y + 28);
    ctx.lineTo(sling.x + 22, sling.y - 6);
    ctx.stroke();
    ctx.strokeStyle = "#a8794c";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(sling.x + 2, sling.y + 26);
    ctx.lineTo(sling.x + 22, sling.y - 7);
    ctx.stroke();

    const bandEnd = projectile && (phase === "dragging" || phase === "ready") ? projectile : { x: rest.x, y: rest.y + 4 };
    ctx.strokeStyle = "#3d3b2c";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(sling.x + 20, sling.y - 7);
    ctx.lineTo(bandEnd.x + 4, bandEnd.y + 3);
    ctx.stroke();
    ctx.restore();
  }

  function drawSlingFront() {
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = "#765037";
    ctx.lineWidth = 15;
    ctx.beginPath();
    ctx.moveTo(sling.x, sling.y + 75);
    ctx.lineTo(sling.x, sling.y + 22);
    ctx.lineTo(sling.x - 22, sling.y - 8);
    ctx.stroke();
    ctx.strokeStyle = "#a97a4e";
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(sling.x, sling.y + 73);
    ctx.lineTo(sling.x, sling.y + 22);
    ctx.lineTo(sling.x - 22, sling.y - 8);
    ctx.stroke();
    ctx.strokeStyle = "rgba(232, 188, 127, .45)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sling.x - 2, sling.y + 65);
    ctx.lineTo(sling.x - 2, sling.y + 25);
    ctx.stroke();

    const bandEnd = projectile && (phase === "dragging" || phase === "ready") ? projectile : { x: rest.x, y: rest.y + 4 };
    ctx.strokeStyle = "#494331";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(sling.x - 23, sling.y - 9);
    ctx.lineTo(bandEnd.x - 5, bandEnd.y + 4);
    ctx.stroke();
    if (projectile && phase === "dragging") {
      ctx.fillStyle = "#6e4932";
      roundedRect(bandEnd.x - 11, bandEnd.y - 2, 22, 10, 4);
      ctx.fill();
    }
    ctx.restore();
  }

  function calculatePrediction() {
    if (!projectile) return { points: [], hit: false };
    const vx = (rest.x - projectile.x) * LAUNCH_POWER;
    const vy = (rest.y - projectile.y) * LAUNCH_POWER;
    const points = [];
    let hit = false;
    for (let t = 0.1; t < 2.25; t += 0.105) {
      const x = rest.x + vx * t;
      const y = rest.y + vy * t + 0.5 * GRAVITY * t * t;
      if (y + PROJECTILE_RADIUS > groundY || x > width + 20 || x < -20) break;
      points.push({ x, y });
      const previousT = Math.max(0, t - 0.105);
      const previousY = rest.y + vy * previousT + 0.5 * GRAVITY * previousT * previousT;
      if (vy + GRAVITY * t > 0 && previousY < target.rimY && y >= target.rimY && Math.abs(x - target.x) < target.width * 0.42) hit = true;
    }
    return { points, hit };
  }

  function drawTrajectory() {
    if (phase !== "dragging") { predictedHit = false; return; }
    const prediction = calculatePrediction();
    predictedHit = prediction.hit;
    prediction.points.forEach((point, index) => {
      const alpha = Math.max(0.16, 0.75 - index * 0.035);
      ctx.fillStyle = prediction.hit ? `rgba(224, 111, 55, ${alpha})` : `rgba(74, 94, 69, ${alpha})`;
      ctx.beginPath();
      ctx.arc(point.x, point.y, Math.max(1.8, 3.5 - index * 0.08), 0, Math.PI * 2);
      ctx.fill();
    });

    const power = Math.min(1, Math.hypot(rest.x - projectile.x, rest.y - projectile.y) / MAX_PULL);
    ctx.fillStyle = "rgba(255, 254, 249, .7)";
    roundedRect(rest.x - 48, rest.y + 76, 96, 6, 3);
    ctx.fill();
    ctx.fillStyle = power > 0.85 ? "#f26a3d" : "#718566";
    roundedRect(rest.x - 48, rest.y + 76, 96 * power, 6, 3);
    ctx.fill();
  }

  function drawTrail() {
    if (phase !== "flying") return;
    trail.forEach((point, index) => {
      const alpha = (index / trail.length) * 0.16 * Math.max(0, point.life);
      ctx.fillStyle = `rgba(242, 106, 61, ${alpha})`;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 5 + index / trail.length * 10, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  function drawProjectile() {
    if (!projectile || !currentFile) return;
    const extension = extensionOf(currentFile.name);
    const color = fileColors[extension] || "#ef6a4b";
    const radius = width < 640 ? 22 : PROJECTILE_RADIUS;
    let y = projectile.y;
    let scale = 1;
    if (phase === "ready" && !reducedMotion) y += Math.sin(elapsed * 2.7) * 1.5;
    if (phase === "success") scale = 0.8;

    ctx.save();
    ctx.translate(projectile.x, y);
    ctx.rotate(projectile.rotation || 0);
    ctx.scale(scale, scale);
    if (phase === "ready" || phase === "dragging") {
      ctx.fillStyle = "rgba(51, 65, 42, .12)";
      ctx.beginPath();
      ctx.ellipse(3, radius + 10, radius * 0.8, 6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowColor = "rgba(59, 60, 38, .18)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.fillStyle = "rgba(255, 255, 255, .15)";
    ctx.beginPath();
    ctx.arc(-6, -7, radius * 0.66, Math.PI * 1.05, Math.PI * 1.7);
    ctx.lineTo(0, 0);
    ctx.fill();

    ctx.strokeStyle = "#3d332b";
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-14, -12); ctx.lineTo(-4, -8);
    ctx.moveTo(14, -12); ctx.lineTo(4, -8);
    ctx.stroke();
    ctx.fillStyle = "#fffdf5";
    ctx.beginPath();
    ctx.ellipse(-8, -5, 5.5, 6, 0, 0, Math.PI * 2);
    ctx.ellipse(8, -5, 5.5, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#283229";
    ctx.beginPath();
    ctx.arc(-6.5, -4, 2, 0, Math.PI * 2);
    ctx.arc(6.5, -4, 2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#fff9eb";
    roundedRect(-17, 6, 34, 14, 5);
    ctx.fill();
    ctx.fillStyle = "#4a493e";
    ctx.font = "500 7px 'DM Mono', monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(extension, 0, 13);
    ctx.restore();
  }

  function drawEffects() {
    particles.forEach((particle) => {
      ctx.save();
      ctx.globalAlpha = Math.min(1, particle.life * 2);
      ctx.translate(particle.x, particle.y);
      ctx.rotate(particle.rotation);
      ctx.fillStyle = particle.color;
      ctx.fillRect(-particle.size / 2, -particle.size / 3, particle.size, particle.size * 0.66);
      ctx.restore();
    });
  }

  function render() {
    drawBackground();
    drawTargetBack();
    drawSlingBack();
    drawTrajectory();
    drawTrail();
    drawProjectile();
    drawSlingFront();
    drawTargetFront();
    drawEffects();
  }

  function frame(now) {
    const dt = Math.min((now - lastTime) / 1000, 0.028);
    lastTime = now;
    const steps = Math.max(1, Math.ceil(dt / 0.008));
    for (let i = 0; i < steps; i++) updatePhysics(dt / steps);
    render();
    requestAnimationFrame(frame);
  }

  canvas.addEventListener("pointerdown", beginAim);
  canvas.addEventListener("pointermove", moveAim);
  canvas.addEventListener("pointerup", endAim);
  canvas.addEventListener("pointercancel", (event) => {
    if (event.pointerId === activePointer) resetProjectile();
  });

  $("#choose-file-button").addEventListener("click", () => fileInput.click());
  anotherButton.addEventListener("click", () => fileInput.click());
  $("#eject-file-button").addEventListener("click", clearFile);
  fileInput.addEventListener("change", () => {
    setFile(fileInput.files[0]);
    fileInput.value = "";
  });

  $("#sound-button").addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    try { localStorage.setItem("fling-sound", soundEnabled ? "on" : "off"); } catch (_) {}
    updateSoundButton();
    if (soundEnabled) tone(440, 0.12, "sine", 0.035, 0, 660);
  });

  function dragHasFiles(event) {
    const types = event.dataTransfer?.types;
    if (!types) return false;
    return typeof types.includes === "function"
      ? types.includes("Files")
      : Array.from(types).includes("Files");
  }

  let dropHideTimer;
  function showDropOverlay() {
    clearTimeout(dropHideTimer);
    dropOverlay.hidden = false;
  }

  function hideDropOverlay() {
    clearTimeout(dropHideTimer);
    dropOverlay.hidden = true;
  }

  window.addEventListener("dragenter", (event) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    showDropOverlay();
  });
  window.addEventListener("dragover", (event) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    showDropOverlay();
  });
  window.addEventListener("dragleave", (event) => {
    if (event.relatedTarget) return;
    clearTimeout(dropHideTimer);
    dropHideTimer = setTimeout(hideDropOverlay, 140);
  });
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    hideDropOverlay();
    const files = event.dataTransfer?.files;
    if (!files?.length) return;
    if (files.length > 1) showToast(`One file at a time — loading ${files[0].name}`);
    setFile(files[0]);
  });
  window.addEventListener("dragend", hideDropOverlay);
  window.addEventListener("blur", hideDropOverlay);

  window.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() === "r") {
      if (currentFile) {
        shotId++;
        resetProjectile();
        setMessage("Shot reset · Drag back and try a new angle");
      }
    }
    if (event.key === "Escape") {
      hideDropOverlay();
      if (phase === "dragging") resetProjectile();
    }
  });

  new ResizeObserver(resizeCanvas).observe(scene);
  document.addEventListener("visibilitychange", () => {
    lastTime = performance.now();
    hideDropOverlay();
  });
  updateSoundButton();
  resizeCanvas();
  loadSavedFiles();
  requestAnimationFrame(frame);
})();
