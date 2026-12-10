# Design charter: Theatres, On Call, Operations, Clinic

Read this before designing anything in these apps. It is shared by all four (canonical copy in
theatres/theme/, synced by scripts/sync-theme.sh).

**Vision.** A calm companion for a surgeon's working day. It sits beside the surgeon in clinic, on call
and in theatre, does the clerical work, and stays quiet otherwise. A good notebook and a sharp
registrar, not a hospital IT system.

**Feel.** Subtle, minimal, spacious and calm everywhere. Simple but powerful. Reference: Notion.

**One family.** The four apps feel like one suite: same theme, matching app icons and wordmarks.

**Used on** phones, laptops and hospital computers, each designed for directly. For now, one user.

## Look

- **Paper and ink.** Warm off-white, near-black text, thin grey rules. No decoration. Dark mode is the
  same, inverted.
- **Two typefaces.** Satoshi for content, with large confident headings. IBM Plex Mono, small and
  uppercase, for labels, buttons and counts.
- **Colour only for meaning.** Rose needs you, amber could be better, sage is good. Everything else grey.
- **Actions** are underlined words. One solid button per screen, for the main action.
- **Icons.** One set of fine line icons in ink grey; no emoji. Icons stand alone only where the meaning
  is obvious (copy, delete, microphone, camera, close, back, search); otherwise a word goes beside them.
- **Motion.** Almost none. Soft, quick and always purposeful: it says where something went or that
  something happened. Never decoration.

## Behaviour

1. Content first; tools stay quiet at the edges.
2. Capture any way: type, paste, screenshot or speak.
3. Nothing is lost: it saves as you type.
4. Hard to do harm by accident: two-tap delete, plain warnings.
5. Claude is invisible: it does the work and the surgeon sees the result, with one quiet signal while it
   works. The surgeon checks and decides.
6. Back to the EPR in one clean copy.
7. Fast for the expert: Notion-style shortcuts, no tutorials.
8. Patient data is guarded: short sign-in, nothing cached.

## Words

Plain British English, short sentences, as a colleague would say it. No filler, no exclamation marks,
no emoji. Clinical terms where they are the right terms.

## Never compromise

- Never lose a dictation.
- Never show the wrong patient.
- Copying to the EPR always works.

## The test for every design

Is it calm, quiet until needed, coloured only for meaning, losing nothing, leaving the surgeon in
charge, and getting them to the EPR faster?
