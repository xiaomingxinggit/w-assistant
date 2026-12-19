function playerPage(frequency, wav = '') {
    return `<!doctype html><meta charset="utf-8">
        <div class="commentsContainer--page"><button onclick="openLive()">打开直播</button></div>
        <main id="player"></main>
        <script>
        let opens = 0;
        async function openLive() {
            opens++;
            const canvas = document.createElement('canvas');
            canvas.width = 160;
            canvas.height = 240;
            const brush = canvas.getContext('2d');
            const timer = setInterval(() => {
                brush.fillStyle = 'hsl(' + ${frequency} + ',50%,50%)';
                brush.fillRect(0, 0, 160, 240);
                brush.fillStyle = '#fff';
                brush.fillRect(8, 200, Date.now() % 1500 / 10, 4);
            }, 80);
            const stream = canvas.captureStream(12);
            const audio = new AudioContext({ sampleRate: 48000 });
            const output = audio.createMediaStreamDestination();
            const wav = '${wav}';
            if (wav) {
                const source = audio.createBufferSource();
                const clip = await audio.decodeAudioData(Uint8Array.from(atob(wav), s => s.charCodeAt(0)).buffer);
                source.buffer = audio.createBuffer(1, clip.length + 2 * audio.sampleRate, audio.sampleRate);
                source.buffer.copyToChannel(clip.getChannelData(0), 0);
                source.loop = true;
                source.connect(output);
                source.start();
            } else if (${frequency}) {
                const tone = audio.createOscillator();
                tone.frequency.value = ${frequency};
                tone.connect(output);
                tone.start();
            }
            if (wav || ${frequency}) stream.addTrack(output.stream.getAudioTracks()[0]);
            player.innerHTML = '<span class="emergeButton--test"><svg><use href="#icon-guanbi"/></svg></span>' +
                '<div class="playerWrap--test"><video muted autoplay playsinline></video></div>';
            player.querySelector('video').srcObject = stream;
            player.firstChild.onclick = () => {
                clearInterval(timer);
                stream.getTracks().forEach(track => track.stop());
                audio.close();
                player.replaceChildren();
            };
        }
        </script>`;
}

module.exports = { playerPage };
