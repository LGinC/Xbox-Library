import type { TrailerCue } from "xbox-native";

// Native code has already merged overlaps into disjoint [start, end) spans.
export function trailerCaptionText(cues: TrailerCue[], position: number) {
  let low = 0, high = cues.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const cue = cues[mid];
    if (position < cue.start) high = mid;
    else if (position < cue.end) return cue.text;
    else low = mid + 1;
  }
  return "";
}
