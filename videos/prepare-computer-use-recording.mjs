import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  paceNarration,
  readApprovedNarration,
} from "./render-voice-comparison.mjs";

const videos = fileURLToPath(new URL("./", import.meta.url));
const output = join(videos, "local/computer-use/promo");
const exportsDirectory = join(videos, "local/exports");
const rawPath = process.argv[2];
if (!rawPath) throw new Error("Pass the path to the 68-second live take.");

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const { films } = await readJson(join(videos, "narration.json"));
const settings = await readJson(join(videos, "local-voices.json"));
const film = films.find(({ id }) => id === "computer-use-recorded");
const voice = settings.voices.find(({ id }) => id === "american-male");
const folder = join(output, voice.id);
const approved = await readApprovedNarration({ folder, film, voice, settings });
const paced = await paceNarration({
  film,
  narration: approved.narration,
  inputPath: approved.narrationPath,
  outputPath: join(output, "narration-paced.wav"),
});

const spec = await readJson(join(videos, "computer-use-recording.json"));
if (paced.cues.at(-1).spokenEnd > spec.duration - 0.3) {
  throw new Error("The approved narration exceeds the film duration.");
}
const run = (args) =>
  execFileSync("ffmpeg", ["-y", "-v", "error", ...args], { stdio: "inherit" });
run([
  "-i",
  join(output, "narration-paced.wav"),
  "-af",
  `pan=stereo|c0=c0|c1=c0,loudnorm=I=-16:TP=-1.5:LRA=11,apad,atrim=duration=${spec.duration}`,
  "-ar",
  "48000",
  join(videos, spec.audio),
]);

// Source seconds. Keep the send and reveal readable and compress the idle gaps.
const segments = [
  { start: 3.3, end: 10, duration: 4.5 },
  { start: 10, end: 21, duration: 3 },
  { start: 21, end: 31, duration: 3 },
  { start: 31, end: 47, duration: 5 },
  { start: 47, end: 57, duration: 4 },
  { start: 57, end: 65, duration: 5.5 },
];
if (
  segments.reduce((duration, segment) => duration + segment.duration, 0) !==
  spec.scenes[1].duration
) {
  throw new Error("The accelerated take must fill the footage scene.");
}
const cuts = segments.map(
  ({ start, end, duration }, i) =>
    `[0:v]trim=start=${start}:end=${end},setpts=(PTS-STARTPTS)*${duration / (end - start)},fps=30[v${i}]`,
);
const inputs = segments.map((_, i) => `[v${i}]`).join("");
run([
  "-i",
  rawPath,
  "-filter_complex",
  `${cuts.join(";")};${inputs}concat=n=${segments.length}:v=1:a=0,scale=1600:900[v]`,
  "-map",
  "[v]",
  "-an",
  "-c:v",
  "libx264",
  "-crf",
  "15",
  "-pix_fmt",
  "yuv420p",
  "-movflags",
  "+faststart",
  join(videos, spec.video),
]);

const timestamp = (seconds) =>
  new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
const captions = paced.cues.map(
  ({ start, spokenEnd, text }, i) =>
    `${i + 1}\n${timestamp(start)} --> ${timestamp(spokenEnd)}\n${text}`,
);
await mkdir(exportsDirectory, { recursive: true });
await writeFile(
  join(exportsDirectory, "korus-computer-use.vtt"),
  `WEBVTT\n\n${captions.join("\n\n")}\n`,
);
