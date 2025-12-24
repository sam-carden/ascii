// Initial Setup
const container = document.getElementById('ascii-container');
const video = document.getElementById('webcam-video');
const canvas = document.getElementById('webcam-canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });

// State
const state = {
    speed: 50,
    frequency: 30,
    charset: 'standard',
    theme: 'light',
    pattern: 'wave',
    time: 0,
    rows: 0,
    cols: 0,
    charWidth: 0,
    charHeight: 0,
    mouseX: 0,
    mouseY: 0,
    mouseActive: false,
    audioContext: null,
    analyser: null,
    source: null,
    dataArray: null,
    timeDomainArray: null,
    audioEnabled: false,
    bass: 0,
    treble: 0,
    amplitude: 0,
    selectedDeviceId: 'default',
    // Camera State
    cameraEnabled: false,
    selectedCameraId: 'default',
    cameraStream: null,
    frameCount: 0,
    // ML State
    segmentationModel: null,
    segmentationMask: null,
    isSegmenting: false,
    // Glitch State
    prevFrameData: null,
    ghostBuffer: null,
    // Pong State
    pong: {
        ballX: 0,
        ballY: 0,
        velX: 1,
        velY: 1,
        pad1Y: 0, // Left paddle (Player/AI)
        pad2Y: 0, // Right paddle (AI)
        score1: 0,
        score2: 0,
        lastTime: 0
    },
    // Ripple State
    ripples: []
};

// Character Sets
const charSets = {
    standard: " .:-=+*#%@@",
    blocks: " ░▒▓█",
    minimal: " .|/-\\",
    matrix: " :.|*#",
};

// --- SOUND EFFECTS (8-BIT) ---
const soundManager = {
    ctx: null,
    enabled: true,
    
    init() {
        if (!this.enabled) return;
        if (!this.ctx) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            this.ctx = new AudioContext();
        }
        if (this.ctx.state === 'suspended') {
            this.ctx.resume();
        }
    },
    
    playTone(freq, type, duration, vol = 0.1, slideFreq = null) {
        if (!this.enabled) return;
        this.init();
        if (!this.ctx) return;
        
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        
        osc.type = type;
        osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
        if (slideFreq) {
            osc.frequency.exponentialRampToValueAtTime(slideFreq, this.ctx.currentTime + duration);
        }
        
        gain.gain.setValueAtTime(vol, this.ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + duration);
        
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        
        osc.start();
        osc.stop(this.ctx.currentTime + duration);
    },
    
    // UI Sounds
    uiClick() {
        // High pitched blip
        this.playTone(800, 'square', 0.1, 0.05);
    },
    
    uiToggle() {
         // Lower mechanical tick
        this.playTone(400, 'triangle', 0.05, 0.05);
    },
    
    uiSlide() {
        // Very short tick for slider movement
        // Throttled in implementation
        this.playTone(600, 'square', 0.02, 0.02);
    },

    // Game Sounds
    pongHit() {
        // Classic ping
        this.playTone(440, 'square', 0.1, 0.1);
    },
    
    pongWall() {
        // Lower thud
        this.playTone(220, 'square', 0.1, 0.1);
    },
    
    pongScore() {
        // Win sound
        this.playTone(440, 'square', 0.1, 0.1);
        setTimeout(() => this.playTone(880, 'square', 0.3, 0.1), 100);
    },
    
    pongMiss() {
        // Lose sound
        this.playTone(200, 'sawtooth', 0.3, 0.1, 50);
    },
    
    ripple() {
        // Water drop effect
        this.playTone(600, 'sine', 0.3, 0.1, 150);
    }
};

// Measure Character Dimensions
function measureChar() {
    const span = document.createElement('span');
    span.textContent = 'A';
    span.style.fontFamily = 'var(--ascii-font)';
    span.style.fontSize = '10px';
    span.style.position = 'absolute';
    span.style.visibility = 'hidden';
    document.body.appendChild(span);
    const rect = span.getBoundingClientRect();
    state.charWidth = rect.width;
    state.charHeight = rect.height; 
    document.body.removeChild(span);
}

function calculateGrid() {
    if (state.charWidth === 0 || state.charHeight === 0) return;
    state.cols = Math.ceil(window.innerWidth / state.charWidth);
    state.rows = Math.ceil(window.innerHeight / state.charHeight);
    
    // Resize canvas to match grid resolution for efficient sampling
    canvas.width = state.cols;
    canvas.height = state.rows;
    // Reset buffers
    state.prevFrameData = null;
    state.ghostBuffer = null;
    
    // Reset Pong
    state.pong.ballX = state.cols / 2;
    state.pong.ballY = state.rows / 2;
    state.pong.pad1Y = state.rows / 2;
    state.pong.pad2Y = state.rows / 2;
}

// --- AUDIO SETUP ---
async function getAudioDevices() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices.filter(device => device.kind === 'audioinput');
    const select = document.getElementById('mic-select');
    
    select.innerHTML = '';
    
    audioInputs.forEach(device => {
        const option = document.createElement('option');
        option.value = device.deviceId;
        option.text = device.label || `Microphone ${select.length + 1}`;
        select.appendChild(option);
    });

    if (state.selectedDeviceId && state.selectedDeviceId !== 'default') {
        select.value = state.selectedDeviceId;
    }
}

async function initAudio(deviceId = 'default') {
    try {
        if (state.audioContext) {
            await state.audioContext.close();
        }
        
        state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
        state.analyser = state.audioContext.createAnalyser();
        state.analyser.fftSize = 256;
        state.analyser.smoothingTimeConstant = 0.8; 
        
        const constraints = {
            audio: {
                deviceId: deviceId !== 'default' ? { exact: deviceId } : undefined
            }
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        state.source = state.audioContext.createMediaStreamSource(stream);
        state.source.connect(state.analyser);
        
        const bufferLength = state.analyser.frequencyBinCount;
        state.dataArray = new Uint8Array(bufferLength);
        state.timeDomainArray = new Uint8Array(bufferLength);
        state.audioEnabled = true;
        state.selectedDeviceId = deviceId;
        
        const toggle = document.getElementById('mic-toggle');
        const indicator = document.getElementById('mic-indicator');
        toggle.checked = true;
        indicator.classList.add('active');

        getAudioDevices();
        
    } catch (err) {
        console.error('Audio initialization failed', err);
        alert('Could not access microphone. Please check permissions.');
        state.audioEnabled = false;
        const toggle = document.getElementById('mic-toggle');
        const indicator = document.getElementById('mic-indicator');
        toggle.checked = false;
        indicator.classList.remove('active');
    }
}

function updateAudio() {
    if (!state.audioEnabled || !state.analyser) return;
    
    state.analyser.getByteFrequencyData(state.dataArray);
    state.analyser.getByteTimeDomainData(state.timeDomainArray);
    
    const binCount = state.dataArray.length;
    let bassSum = 0;
    let trebleSum = 0;
    let totalSum = 0;
    
    for (let i = 0; i < binCount; i++) {
        totalSum += state.dataArray[i];
        if (i < binCount / 3) {
            bassSum += state.dataArray[i];
        } else if (i > binCount * 0.6) {
            trebleSum += state.dataArray[i];
        }
    }
    
    state.bass = (bassSum / (binCount / 3)) / 255;
    state.treble = (trebleSum / (binCount / 3)) / 255;
    state.amplitude = (totalSum / binCount) / 255;
}

// --- ML SEGMENTATION SETUP ---
function initSegmentation() {
    if (state.segmentationModel) return;

    try {
        const selfieSegmentation = new SelfieSegmentation({locateFile: (file) => {
            return `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/${file}`;
        }});

        selfieSegmentation.setOptions({
            modelSelection: 1, 
        });

        selfieSegmentation.onResults(onSegmentationResults);
        state.segmentationModel = selfieSegmentation;
    } catch (e) {
        console.error("Failed to load MediaPipe", e);
    }
}

function onSegmentationResults(results) {
    state.segmentationMask = results.segmentationMask;
    state.isSegmenting = false;
}

// --- CAMERA SETUP ---
async function getVideoDevices() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter(device => device.kind === 'videoinput');
    const select = document.getElementById('camera-select');
    
    select.innerHTML = '';
    
    videoInputs.forEach(device => {
        const option = document.createElement('option');
        option.value = device.deviceId;
        option.text = device.label || `Camera ${select.length + 1}`;
        select.appendChild(option);
    });

    if (state.selectedCameraId && state.selectedCameraId !== 'default') {
        select.value = state.selectedCameraId;
    }
}

async function initCamera(deviceId = 'default') {
    try {
        if (state.cameraStream) {
            state.cameraStream.getTracks().forEach(track => track.stop());
        }

        const constraints = {
            video: {
                deviceId: deviceId !== 'default' ? { exact: deviceId } : undefined,
                width: { ideal: 320 }, 
                height: { ideal: 240 }
            }
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        state.cameraStream = stream;
        video.srcObject = stream;
        await video.play();

        state.cameraEnabled = true;
        state.selectedCameraId = deviceId;
        state.frameCount = 0;
        
        // Init ML if not already
        initSegmentation();

        const toggle = document.getElementById('cam-toggle');
        const indicator = document.getElementById('cam-indicator');
        toggle.checked = true;
        indicator.classList.add('active');

        getVideoDevices();
    } catch (err) {
        console.error('Camera initialization failed', err);
        alert('Could not access camera. Please check permissions.');
        state.cameraEnabled = false;
        const toggle = document.getElementById('cam-toggle');
        const indicator = document.getElementById('cam-indicator');
        toggle.checked = false;
        indicator.classList.remove('active');
    }
}

function getBrightness(r, g, b) {
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

// Patterns
const patterns = {
    wave: (x, y, rows, cols, time) => {
        const cx = cols / 2;
        const cy = rows / 2;
        const aspect = state.charWidth / state.charHeight;
        const freqScale = state.frequency * 0.005;
        
        let dx = (x - cx);
        let dy = (y - cy) / aspect;
        
        if (state.mouseActive) {
             const mx = (state.mouseX / state.charWidth) - cx;
             const my = (state.mouseY / state.charHeight - cy) / aspect;
             const mDist = Math.sqrt((dx - mx)**2 + (dy - my)**2);
             const ripple = Math.sin(mDist * 0.5 - time * 5) * Math.max(0, 1 - mDist/20);
             dx += ripple * 5;
             dy += ripple * 5;
        }

        const dist = Math.sqrt(dx * dx + dy * dy);
        let z = Math.sin(dist * freqScale - time);
        
        if (state.audioEnabled && state.timeDomainArray) {
            const waveIndex = Math.floor((dist * 2) + time * 10) % state.timeDomainArray.length;
            const waveformValue = (state.timeDomainArray[waveIndex] / 128.0) - 1.0;
            const mix = Math.min(1, state.amplitude * 3);
            z = z * (1 - mix) + (waveformValue * 3) * mix;
        }
        return z;
    },
    
    rain: (x, y, rows, cols, time) => {
        const noise = Math.sin(x * 0.5 + time * 0.1) * Math.cos(x * 0.2);
        const drop = (y + time * (state.speed * 0.5) + noise * 10) % rows;
        return (Math.sin(drop * 0.5) > 0.8) ? 1 : -1;
    },

    noise: (x, y, rows, cols, time) => {
        const scale = state.frequency * 0.01;
        const val = Math.sin(x * scale + time) * Math.cos(y * scale + time * 0.5);
        const val2 = Math.sin(x * scale * 2 - time) * Math.cos(y * scale * 2 + time);
        return (val + val2) / 2;
    },
    
    dancer: (x, y, rows, cols, time) => {
        const cx = cols / 2;
        const cy = rows / 2;
        const aspect = state.charWidth / state.charHeight;
        
        let dx = (x - cx);
        let dy = (y - cy);
        
        const headBounce = state.audioEnabled ? Math.sin(time * 10) * (state.bass * 2) : 0;
        
        const headY = -6 + headBounce;
        const headDist = Math.sqrt(dx*dx + ((dy - headY)/aspect)**2);
        if (headDist < 4) return 1; 
        
        if (Math.abs(dx) < 1 && dy > (-2 + headBounce) && dy < 8) return 1;
        
        const armLen = 8;
        
        function sdSegment(px, py, ax, ay, bx, by) {
            const pax = px - ax, pay = py - ay;
            const bax = bx - ax, bay = by - ay;
            const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
            const dx = pax - bax * h;
            const dy = pay - bay * h;
            return Math.sqrt(dx * dx + dy * dy);
        }

        const shoulderY = 0 + headBounce;
        const leftArmAngle = -0.5 + (state.audioEnabled ? state.amplitude * 4 : Math.sin(time) * 0.5);
        const rightArmAngle = 0.5 - (state.audioEnabled ? state.amplitude * 4 : Math.sin(time) * 0.5);

        const laX = Math.sin(leftArmAngle) * armLen;
        const laY = Math.cos(leftArmAngle) * armLen;
        
        if (sdSegment(dx, dy, 0, shoulderY, -6, shoulderY + 4 - (state.amplitude * 10)) < 1.0) return 1; 
        if (sdSegment(dx, dy, 0, shoulderY, 6, shoulderY + 4 - (state.amplitude * 10)) < 1.0) return 1;

        if (sdSegment(dx, dy, 0, 8, -4, 16) < 1.0) return 1;
        if (sdSegment(dx, dy, 0, 8, 4, 16) < 1.0) return 1;
        
        if (dy > 16) return -0.8; 

        return -1;
    },
    
    face: (x, y, rows, cols, time) => {
        return -1;
    },

    glitch_dimension: (x, y, rows, cols, time) => {
        return -1; // Handled in render()
    },
    
    ripple: (x, y, rows, cols, time) => {
        let totalAmp = 0;
        const aspect = state.charWidth / state.charHeight;
        
        for (const r of state.ripples) {
            const age = time - r.startTime;
            if (age < 0) continue;
            
            const dx = x - r.x;
            const dy = (y - r.y) / aspect;
            const dist = Math.sqrt(dx*dx + dy*dy);
            
            // Physical wave parameters
            const waveSpeed = 25;      // Speed of the wave front
            const wavelength = 6;      // Distance between peaks
            const frequency = (Math.PI * 2) / wavelength;
            
            // Distance from the wave center (expanding ring)
            const centerDist = age * waveSpeed;
            const distDiff = dist - centerDist;
            
            // Envelope: Confines the wave to a packet around the center distance
            // We widen it slightly (divisor 6) to allow more visible rings
            const envelope = Math.exp(-Math.pow(distDiff / 6, 2));
            
            // Traveling Sine Wave: cos(k * r - w * t)
            // But since we track the packet center, we can just oscillate based on distance from that center
            // relative to phase. 
            const carrier = Math.sin(distDiff * frequency);
            
            // Decay: Amplitude falls off with time and slightly with distance (1/sqrt(r) approx)
            // But we use a simpler time decay
            const strength = r.strength || 1.0;
            const decayRate = r.decaySpeed || 0.3;
            const timeDecay = Math.max(0, 1 - age * decayRate);
            
            totalAmp += carrier * envelope * timeDecay * strength;
        }
        
        // Map amplitude to character range
        const z = -1 + (Math.abs(totalAmp) * 2.5);
        return Math.max(-1, Math.min(1, z));
    },

    pong: (x, y, rows, cols, time) => {
        // Pong Update Logic
        // We do this inside render loop, but cleaner to separate if needed.
        // For simplicity, we update state here or before. 
        // Let's do rendering here based on updated state.
        
        // Background
        const cx = cols / 2;
        const cy = rows / 2;
        
        // Net
        if (Math.abs(x - cx) < 0.5 && y % 4 < 2) return 0.2;
        
        // Ball with trail effect when moving fast
        const ballDist = Math.sqrt((x - state.pong.ballX)**2 + (y - state.pong.ballY)**2);
        if (ballDist < 1.5) return 1.0;
        
        // Trail effect - show ghost balls behind when moving fast
        if (state.audioEnabled && state.amplitude > 0.3) {
            const trailLength = Math.floor(state.amplitude * 3);
            for (let i = 1; i <= trailLength; i++) {
                const trailX = state.pong.ballX - state.pong.velX * i * 0.5;
                const trailY = state.pong.ballY - state.pong.velY * i * 0.5;
                const trailDist = Math.sqrt((x - trailX)**2 + (y - trailY)**2);
                if (trailDist < 1.0) {
                    return 0.3 * (1 - i / trailLength); // Fade out trail
                }
            }
        }
        
        // Paddle 1 (Left)
        if (Math.abs(x - 4) < 1 && Math.abs(y - state.pong.pad1Y) < 4) return 1.0;
        
        // Paddle 2 (Right)
        if (Math.abs(x - (cols - 4)) < 1 && Math.abs(y - state.pong.pad2Y) < 4) return 1.0;
        
        // Score
        // Simple digit rendering is hard in procedurals without font map.
        // Let's skip score or display in DOM overlay? 
        // Let's draw dots for score at top.
        if (y < 4) {
            // P1 Score dots
            if (x < state.pong.score1 * 2 + 10 && x > 10 && x % 2 === 0) return 0.5;
            // P2 Score dots
            if (x > cols - 10 - state.pong.score2 * 2 && x < cols - 10 && x % 2 === 0) return 0.5;
        }

        return -1;
    }
};

// Render Loop
function init() {
    measureChar();
    calculateGrid();
    getAudioDevices();
    getVideoDevices();
    requestAnimationFrame(animate);
}

async function animate(timestamp) {
    if (state.audioEnabled) updateAudio();
    
    const speedFactor = 0.05;
    const audioSpeedMod = state.audioEnabled ? (1 + Math.pow(state.amplitude, 2) * 80) : 1;
    const trebleMod = state.audioEnabled ? (1 + state.treble) : 1;
    
    const useSteadyTime = (state.pattern === 'dancer' || state.pattern === 'face' || state.pattern === 'pong' || state.pattern === 'ripple');
    state.time += state.speed * speedFactor * 0.016 * (useSteadyTime ? 1 : audioSpeedMod * trebleMod);
    
    // Cleanup ripples
    if (state.pattern === 'ripple') {
         state.ripples = state.ripples.filter(r => (state.time - r.startTime) < 5);
    }

    state.frameCount++;

    if ((state.pattern === 'face' || state.pattern === 'glitch_dimension') && state.cameraEnabled && state.segmentationModel && !state.isSegmenting && video.readyState === 4) {
        state.isSegmenting = true;
        await state.segmentationModel.send({image: video});
    }
    
    // Pong Logic
    if (state.pattern === 'pong') {
        const { rows, cols } = state;
        const p = state.pong;
        
        // Game Speed: Base speed + Audio Amplitude
        // Volume directly controls ball speed - louder = faster!
        // Exponential curve for dramatic effect
        const baseSpeed = 0.5;
        const audioBoost = state.audioEnabled ? Math.pow(state.amplitude, 0.7) * 15 : 0;
        const gameSpeed = baseSpeed + audioBoost;
        
        p.ballX += p.velX * gameSpeed;
        p.ballY += p.velY * gameSpeed;
        
        // Wall Bounce (Top/Bottom) - clamp position
        if (p.ballY < 0) {
            p.ballY = 0;
            p.velY *= -1;
            soundManager.pongWall();
        }
        if (p.ballY > rows) {
            p.ballY = rows;
            p.velY *= -1;
            soundManager.pongWall();
        }
        
        // Paddle AI (Both sides auto-play for now, or P1 follows mouse?)
        // P1 follows Mouse Y (if active), else AI
        if (state.mouseActive) {
            p.pad1Y = (state.mouseY / state.charHeight); // Approximate map
            p.pad1Y = Math.max(4, Math.min(rows - 4, p.pad1Y)); // Clamp
        } else {
            // AI Lag - make AI slightly worse at high speeds for challenge
            const aiSpeed = 0.1 * (1 - Math.min(0.5, gameSpeed * 0.05));
            p.pad1Y += (p.ballY - p.pad1Y) * aiSpeed * gameSpeed;
        }
        
        // P2 AI - also gets harder at high speeds
        const ai2Speed = 0.08 * (1 - Math.min(0.4, gameSpeed * 0.05));
        p.pad2Y += (p.ballY - p.pad2Y) * ai2Speed * gameSpeed;
        p.pad2Y = Math.max(4, Math.min(rows - 4, p.pad2Y)); // Clamp
        
        // Paddle Collision
        // Left Pad (x ~ 4)
        if (p.ballX < 6 && Math.abs(p.ballY - p.pad1Y) < 5 && p.velX < 0) {
            p.velX *= -1;
            soundManager.pongHit();
            // Add spin based on where ball hits paddle (top = up spin, bottom = down spin)
            const hitOffset = (p.ballY - p.pad1Y) / 5;
            p.velY += hitOffset * 0.3;
            // Speed boost on hit when loud
            if (state.audioEnabled && state.amplitude > 0.2) {
                p.velX *= 1.1;
                p.velY *= 1.1;
            }
        }
        
        // Right Pad (x ~ cols-4)
        if (p.ballX > cols - 6 && Math.abs(p.ballY - p.pad2Y) < 5 && p.velX > 0) {
            p.velX *= -1;
            soundManager.pongHit();
            const hitOffset = (p.ballY - p.pad2Y) / 5;
            p.velY += hitOffset * 0.3;
            // Speed boost on hit when loud
            if (state.audioEnabled && state.amplitude > 0.2) {
                p.velX *= 1.1;
                p.velY *= 1.1;
            }
        }
        
        // Limit max velocity to prevent chaos
        const maxVel = 3;
        p.velX = Math.max(-maxVel, Math.min(maxVel, p.velX));
        p.velY = Math.max(-maxVel, Math.min(maxVel, p.velY));
        
        // Reset / Score
        if (p.ballX < 0) {
            p.score2++;
            soundManager.pongMiss();
            p.ballX = cols/2; p.ballY = rows/2; p.velX = 1;
        }
        if (p.ballX > cols) {
            p.score1++;
            soundManager.pongMiss(); // Or score sound depending on perspective
            p.ballX = cols/2; p.ballY = rows/2; p.velX = -1;
        }
    }

    render();
    requestAnimationFrame(animate);
}

function render() {
    if (state.rows === 0 || state.cols === 0) return;

    const { rows, cols, time, charset, pattern } = state;
    const chars = charSets[charset];
    const len = chars.length;
    let output = '';

    const amp = state.audioEnabled ? state.amplitude : 0;
    const isGlitching = (pattern !== 'glitch_dimension' && amp > 0.05);

    if ((pattern === 'face' || pattern === 'glitch_dimension') && state.cameraEnabled && video.readyState === 4) {
        
        ctx.drawImage(video, 0, 0, cols, rows);
        const frame = ctx.getImageData(0, 0, cols, rows);
        const data = frame.data;
        
        if (pattern === 'glitch_dimension') {
            if (!state.prevFrameData || state.prevFrameData.length !== data.length) {
                state.prevFrameData = new Uint8ClampedArray(data);
                state.ghostBuffer = new Uint8ClampedArray(data.length).fill(0);
            }
            const decay = 0.85 - (state.bass * 0.2); 
            for(let i=0; i<state.ghostBuffer.length; i++) {
                state.ghostBuffer[i] *= decay;
            }
            if (amp > 0.1) {
                for(let i=0; i<data.length; i+=4) {
                    const b = (data[i] + data[i+1] + data[i+2])/3;
                    if (b > 100) {
                        const ghostAmt = Math.min(255, b * amp * 2);
                        state.ghostBuffer[i] = Math.max(state.ghostBuffer[i], ghostAmt);
                        state.ghostBuffer[i+1] = Math.max(state.ghostBuffer[i+1], ghostAmt);
                        state.ghostBuffer[i+2] = Math.max(state.ghostBuffer[i+2], ghostAmt);
                    }
                }
            }
        }

        let maskData = null;
        if (state.segmentationMask) {
            if (!state.maskCanvas) {
                state.maskCanvas = document.createElement('canvas');
                state.maskCanvas.width = cols;
                state.maskCanvas.height = rows;
                state.maskCtx = state.maskCanvas.getContext('2d');
            }
            if (state.maskCanvas.width !== cols) {
                 state.maskCanvas.width = cols;
                 state.maskCanvas.height = rows;
            }
            state.maskCtx.clearRect(0, 0, cols, rows);
            state.maskCtx.drawImage(state.segmentationMask, 0, 0, cols, rows);
            const maskFrame = state.maskCtx.getImageData(0, 0, cols, rows);
            maskData = maskFrame.data;
        }

        for (let y = 0; y < rows; y++) {
            let rowStr = '';
            
            // Glitch Dimension Logic: Row Displacement & Chaos
            let sampleY = y;
            let sampleXOffset = 0;

            if (pattern === 'glitch_dimension') {
                // EXTREME CHAOS MODE
                if (state.bass > 0.05) {
                    const warp = Math.tan(y * 0.05 + time * 2) * state.bass * 15; 
                    sampleY = Math.floor(y + warp);
                }
                if (state.amplitude > 0.01) {
                    if (state.dataArray) {
                        const bin = Math.floor((y / rows) * state.dataArray.length) % state.dataArray.length;
                        const freqVal = state.dataArray[bin] / 255.0;
                        sampleXOffset = Math.floor((freqVal - 0.5) * state.amplitude * 80); 
                    }
                }
            } else if (isGlitching && Math.random() < amp * 0.5) {
                if (Math.random() < (amp * 0.2)) {
                     // Standard glitch row shift
                     // Not implemented here for video mode in original code, but logic matches
                }
            }
            
            for (let x = 0; x < cols; x++) {
                
                let effectiveX = x;
                let effectiveY = sampleY;
                
                // KALEIDOSCOPE EFFECT (Glitch Dimension)
                if (pattern === 'glitch_dimension' && state.amplitude > 0.2) {
                     effectiveX = Math.abs(x - cols/2) + (state.amplitude * 10); 
                     effectiveY = Math.abs(sampleY - rows/2);
                     if (state.treble > 0.4) {
                         const temp = effectiveX;
                         effectiveX = effectiveY * (cols/rows);
                         effectiveY = temp * (rows/cols);
                     }
                     effectiveX = Math.floor(effectiveX + cols/2) % cols;
                     effectiveY = Math.floor(effectiveY + rows/2) % rows;
                }

                let sampleX = effectiveX + sampleXOffset;
                sampleX = (sampleX + cols * 10) % cols; 
                effectiveY = (effectiveY + rows * 10) % rows;
                
                const i = (effectiveY * cols + sampleX) * 4;
                const r = data[i];
                const g = data[i + 1];
                const b = data[i + 2];
                
                // Mirror
                const mirrorI = (effectiveY * cols + (cols - 1 - sampleX)) * 4;
                const mR = data[mirrorI];
                const mG = data[mirrorI+1];
                const mB = data[mirrorI+2];
                
                let brightness = getBrightness(mR, mG, mB);

                if (pattern === 'glitch_dimension' && state.ghostBuffer) {
                    const ghostMirrorI = (effectiveY * cols + (cols - 1 - sampleX)) * 4; 
                    let gVal = state.ghostBuffer[ghostMirrorI] / 255.0;
                    if (state.treble > 0.3) gVal = 1.0 - gVal;
                    brightness = Math.max(brightness, gVal); 
                }
                
                let isSubject = true;
                if (maskData && pattern === 'face') { 
                    const maskVal = maskData[mirrorI]; 
                    if (maskVal < 100) isSubject = false;
                }

                let val = 0;
                
                if (pattern === 'glitch_dimension' || isSubject) {
                    val = (brightness - 0.2) * 1.5;
                    val = Math.max(0, Math.min(1, val));
                    if (pattern === 'glitch_dimension' && state.treble > 0.2) {
                        if (Math.random() < state.treble * 0.5) val = 0; 
                    }
                } else {
                    val = 0; 
                }

                let index = Math.floor(val * (len - 1));
                
                if ((isGlitching || pattern === 'glitch_dimension') && Math.random() < amp * 0.1) {
                    index = Math.floor(Math.random() * len);
                }
                
                if (index === 0) {
                     rowStr += ' '; 
                } else {
                     rowStr += chars[index];
                }
            }
            output += rowStr + '\n';
        }
        
        if (state.prevFrameData && pattern === 'glitch_dimension') {
             state.prevFrameData.set(data);
        }

    } else {
        const patternFunc = patterns[pattern] || patterns.wave;
        for (let y = 0; y < rows; y++) {
            let rowStr = '';
            
            let rowShift = 0;
            if (isGlitching && Math.random() < amp * 0.5) {
                if (Math.random() < (amp * 0.2)) {
                     rowShift = Math.floor((Math.random() - 0.5) * cols * amp * 0.5);
                }
            }

            for (let x = 0; x < cols; x++) {
                let sampleX = x + rowShift;
                let z = patternFunc(sampleX, y, rows, cols, time);
                let index = Math.floor(((z + 1) / 2) * len);
                if (isGlitching && Math.random() < amp * 0.1) {
                    index = Math.floor(Math.random() * len);
                }
                let charIndex = Math.max(0, Math.min(len - 1, index));
                rowStr += chars[charIndex];
            }
            output += rowStr + '\n';
        }
    }

    container.textContent = output;
}

window.addEventListener('resize', () => {
    measureChar();
    calculateGrid();
    render();
});

window.addEventListener('mousedown', (e) => {
    soundManager.init(); // Initialize audio context on user gesture
    
    // Prevent ripples if clicking on control panel
    if (e.target.closest('#control-panel')) return;

    if (state.pattern === 'ripple') {
        const gridX = e.clientX / state.charWidth;
        const gridY = e.clientY / state.charHeight;
        
        soundManager.ripple();
        
        // Main strong ripple
        state.ripples.push({
            x: gridX,
            y: gridY,
            startTime: state.time,
            strength: 1.0,
            decaySpeed: 0.3
        });

        // Add 2-3 smaller "splash" droplets nearby
        const drops = Math.floor(Math.random() * 2) + 1;
        for(let i=0; i<drops; i++) {
            const angle = Math.random() * Math.PI * 2;
            const dist = 2 + Math.random() * 3;
            state.ripples.push({
                x: gridX + Math.cos(angle) * dist,
                y: gridY + Math.sin(angle) * dist,
                startTime: state.time + 0.1 + Math.random() * 0.2, // Slight delay
                strength: 0.5 + Math.random() * 0.3,
                decaySpeed: 0.5 + Math.random() * 0.2 // Faster decay
            });
        }
    }
});

window.addEventListener('mousemove', (e) => {
    state.mouseX = e.clientX;
    state.mouseY = e.clientY;
    state.mouseActive = true;
    clearTimeout(window.mouseTimer);
    window.mouseTimer = setTimeout(() => {
        state.mouseActive = false;
    }, 1000);
});

document.getElementById('speed').addEventListener('input', (e) => {
    state.speed = parseFloat(e.target.value);
    document.getElementById('speed-value').textContent = Math.round(state.speed);
    // Throttled sound for slider?
    if (Math.random() > 0.8) soundManager.uiSlide();
});

document.getElementById('frequency').addEventListener('input', (e) => {
    state.frequency = parseFloat(e.target.value);
    document.getElementById('frequency-value').textContent = Math.round(state.frequency);
    if (Math.random() > 0.8) soundManager.uiSlide();
});

document.getElementById('charset').addEventListener('change', (e) => {
    state.charset = e.target.value;
    soundManager.uiClick();
});

document.getElementById('pattern-select').addEventListener('change', (e) => {
    state.pattern = e.target.value;
    soundManager.uiClick();
    
    const camGroup = document.getElementById('camera-group');
    const camToggle = document.getElementById('camera-toggle-group');
    
    if (state.pattern === 'face' || state.pattern === 'glitch_dimension') {
        camGroup.style.display = 'flex';
        camToggle.style.display = 'flex';
    } else {
        camGroup.style.display = 'none';
        camToggle.style.display = 'none';
    }
});

document.getElementById('theme-toggle').addEventListener('change', (e) => {
    soundManager.uiToggle();
    state.theme = e.target.checked ? 'dark' : 'light';
    document.body.classList.toggle('dark-mode', e.target.checked);
    const indicator = document.getElementById('theme-indicator');
    if (e.target.checked) {
        indicator.classList.add('active');
    } else {
        indicator.classList.remove('active');
    }
});

document.getElementById('mic-toggle').addEventListener('change', (e) => {
    soundManager.uiToggle();
    const indicator = document.getElementById('mic-indicator');
    if (e.target.checked) {
        initAudio(state.selectedDeviceId);
    } else {
        state.audioEnabled = false;
        if (state.audioContext) state.audioContext.suspend();
        indicator.classList.remove('active');
    }
});

document.getElementById('mic-select').addEventListener('change', (e) => {
    soundManager.uiClick();
    state.selectedDeviceId = e.target.value;
    if (state.audioEnabled) {
        initAudio(state.selectedDeviceId);
    }
});

document.getElementById('cam-toggle').addEventListener('change', (e) => {
    soundManager.uiToggle();
    const indicator = document.getElementById('cam-indicator');
    if (e.target.checked) {
        initCamera(state.selectedCameraId);
    } else {
        state.cameraEnabled = false;
        if (state.cameraStream) state.cameraStream.getTracks().forEach(t => t.stop());
        indicator.classList.remove('active');
        video.srcObject = null;
    }
});

document.getElementById('camera-select').addEventListener('change', (e) => {
    soundManager.uiClick();
    state.selectedCameraId = e.target.value;
    if (state.cameraEnabled) {
        initCamera(state.selectedCameraId);
    }
});

navigator.mediaDevices.addEventListener('devicechange', () => {
    getAudioDevices();
    getVideoDevices();
});

// Initialize theme indicator
document.addEventListener('DOMContentLoaded', () => {
    const themeToggle = document.getElementById('theme-toggle');
    const themeIndicator = document.getElementById('theme-indicator');
    if (themeToggle.checked) {
        themeIndicator.classList.add('active');
    }
    
    // Initialize slider values
    document.getElementById('speed-value').textContent = Math.round(state.speed);
    document.getElementById('frequency-value').textContent = Math.round(state.frequency);
    
    // Minimize button functionality
    const minimizeBtn = document.getElementById('minimize-btn');
    const panel = document.getElementById('control-panel');
    const minimizeIcon = minimizeBtn.querySelector('.minimize-icon');
    const expandIcon = minimizeBtn.querySelector('.expand-icon');
    
    minimizeBtn.addEventListener('click', () => {
        soundManager.uiClick();
        const isCollapsed = panel.classList.toggle('collapsed');
        minimizeBtn.classList.toggle('collapsed', isCollapsed);
        
        if (isCollapsed) {
            minimizeBtn.title = 'Expand';
        } else {
            minimizeBtn.title = 'Minimize';
        }
    });
});

init();
