package jp.luana.musicalchairs;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;

import java.io.File;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * The sound editor: see a pad's sound as a waveform, mark a part and change it,
 * or slice it into pieces and put each piece on its own pad.
 * Started with EXTRA_PAD; finishes with RESULT_OK when pad files changed
 * (EXTRA_RECORD asks the main screen to record the pad again, EXTRA_MESSAGE is shown there).
 */
public class EditorActivity extends Activity {
    static final String EXTRA_PAD = "pad";
    static final String EXTRA_PADS = "pads";
    static final String EXTRA_RECORD = "record";
    static final String EXTRA_MESSAGE = "message";

    private static final int MAX_UNDO = 20;
    private static final int MAX_SECONDS = 30;
    private static final int BG = Color.parseColor("#263238");
    private static final int WAVE_BG = Color.parseColor("#1F2A2F");
    private static final int RULER_BG = Color.parseColor("#1A2327");
    private static final int YELLOW = Color.parseColor("#FFD54F");
    private static final int GREY = Color.parseColor("#78909C");

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final int rate = Samples.RATE;
    private int pad;
    private int padCount;
    private float[] samples;
    private boolean slicing = false;
    private int a, b;                       // the marked part (edit) or the chosen slice (slice)
    private List<Integer> cuts = new ArrayList<>();
    private int sel = 0;
    private int startPad;
    private float sensitivity = 0.5f;
    private double viewA, viewB;
    private final ArrayDeque<Snapshot> undo = new ArrayDeque<>();
    private final ArrayDeque<Snapshot> redo = new ArrayDeque<>();
    private boolean changed = false;
    private boolean loop = false;
    private boolean snap = true;

    private AudioTrack track;
    private int playFrom, playLen;          // what the track holds: samples playFrom..playFrom+playLen
    private int playOffset;                 // where in the track it started
    private boolean playWhole;
    private boolean playLooping;
    private double playhead = -1;

    private WaveView wave;
    private OverviewView overview;
    private TextView flash, info, sliceCount, fitNote;
    private Button tabEdit, tabSlice, undoButton, redoButton, saveButton, playButton, loopButton, snapButton;
    private Button cropButton, cutButton, playWholeButton, sliceHereButton, mergeButton, clearButton, sendButton;
    private final List<Button> chips = new ArrayList<>();
    private LinearLayout editTools, sliceTools;

    private static final class Snapshot {
        final float[] samples; final int a, b, sel; final List<Integer> cuts;
        Snapshot(float[] s, int a, int b, List<Integer> cuts, int sel) {
            this.samples = s; this.a = a; this.b = b; this.cuts = cuts; this.sel = sel;
        }
    }

    // ---------- Starting up ----------

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        pad = getIntent().getIntExtra(EXTRA_PAD, 0);
        padCount = getIntent().getIntExtra(EXTRA_PADS, 4);
        startPad = pad;
        short[] pcm = Samples.readWav(padFile(pad));
        if (pcm == null || pcm.length < 2) {
            finish();
            return;
        }
        samples = Samples.toFloat(pcm);
        a = 0; b = samples.length;
        viewA = 0; viewB = samples.length;
        buildUi();
        refresh();
    }

    @Override
    protected void onPause() {
        stopPlaying();
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        cancel();
    }

    private File padFile(int i) {
        return Samples.padFile(this, i);
    }

    private int padColor(int i) {
        return Color.parseColor(MainActivity.PAD_COLORS[i]);
    }

    // ---------- Building the screen ----------

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private TextView label(String s, float sp) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        return t;
    }

    private Button btn(String s, View.OnClickListener click) {
        Button x = new Button(this);
        x.setText(s);
        x.setAllCaps(false);
        x.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        x.setMinWidth(0);
        x.setMinimumWidth(0);
        x.setPadding(dp(6), 0, dp(6), 0);
        x.setOnClickListener(click);
        style(x, false);
        return x;
    }

    // "on" buttons are white with dark writing
    private void style(Button x, boolean on) {
        x.setBackgroundTintList(ColorStateList.valueOf(on ? Color.WHITE : Color.argb(40, 255, 255, 255)));
        x.setTextColor(on ? Color.parseColor("#222222") : Color.WHITE);
    }

    private LinearLayout row(View... views) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        for (View v : views) r.addView(v, new LinearLayout.LayoutParams(0, dp(50), 1));
        return r;
    }

    private TextView heading(String s) {
        TextView t = label(s.toUpperCase(Locale.ROOT), 11);
        t.setAlpha(0.6f);
        t.setLetterSpacing(0.06f);
        t.setPadding(dp(4), dp(10), 0, 0);
        return t;
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        root.setPadding(dp(10), dp(8), dp(10), dp(6));

        // Top bar: close, title, undo / redo, save
        TextView title = label("Sound pad " + (pad + 1), 19);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setPadding(dp(8), 0, 0, 0);
        View swatch = new View(this);
        swatch.setBackgroundColor(padColor(pad));
        Button close = btn("✕", v -> cancel());
        undoButton = btn("↶", v -> doUndo());
        redoButton = btn("↷", v -> doRedo());
        saveButton = btn("✓ Save", v -> save());
        undoButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        redoButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        saveButton.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.addView(close, new LinearLayout.LayoutParams(dp(48), dp(48)));
        LinearLayout.LayoutParams sw = new LinearLayout.LayoutParams(dp(14), dp(14));
        sw.leftMargin = dp(8);
        top.addView(swatch, sw);
        top.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        top.addView(undoButton, new LinearLayout.LayoutParams(dp(48), dp(48)));
        top.addView(redoButton, new LinearLayout.LayoutParams(dp(48), dp(48)));
        top.addView(saveButton, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)));
        root.addView(top);

        // Edit / Slice tabs
        tabEdit = btn("〰 Edit", v -> setSlicing(false));
        tabSlice = btn("✂ Slice", v -> setSlicing(true));
        root.addView(row(tabEdit, tabSlice));

        // The waveform, with a message that flashes over it
        android.widget.FrameLayout waveBox = new android.widget.FrameLayout(this);
        wave = new WaveView(this);
        waveBox.addView(wave);
        flash = label("", 14);
        flash.setBackgroundColor(Color.argb(190, 0, 0, 0));
        flash.setPadding(dp(12), dp(5), dp(12), dp(5));
        flash.setAlpha(0f);
        android.widget.FrameLayout.LayoutParams fl = new android.widget.FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        fl.topMargin = dp(34);
        waveBox.addView(flash, fl);
        LinearLayout.LayoutParams wl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1);
        wl.topMargin = dp(4);
        root.addView(waveBox, wl);

        overview = new OverviewView(this);
        LinearLayout.LayoutParams ol = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(40));
        ol.topMargin = dp(6);
        root.addView(overview, ol);

        info = label("", 12);
        info.setAlpha(0.8f);
        info.setPadding(dp(4), dp(4), 0, dp(2));
        root.addView(info);

        // Shared controls
        playButton = btn("▶ Play", v -> { if (track != null && !playWhole) stopPlaying(); else play(-1, false); });
        playButton.setTypeface(Typeface.DEFAULT_BOLD);
        loopButton = btn("🔁 Loop", v -> { loop = !loop; refresh(); });
        snapButton = btn("🧲 Snap", v -> { snap = !snap; refresh(); });
        root.addView(row(playButton, loopButton, snapButton,
                btn("−", v -> zoom(2, (viewA + viewB) / 2)),
                btn("+", v -> zoom(0.5, (viewA + viewB) / 2)),
                btn("Fit", v -> { viewA = 0; viewB = samples.length; redraw(); })));

        // The tools under it scroll
        ScrollView scroll = new ScrollView(this);
        LinearLayout tools = new LinearLayout(this);
        tools.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(tools);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 0.95f));

        editTools = new LinearLayout(this);
        editTools.setOrientation(LinearLayout.VERTICAL);
        cropButton = btn("✂ Trim to mark", v -> edit("Trimmed", this::crop));
        cutButton = btn("Cut out", v -> edit("Cut out", this::cutOut));
        editTools.addView(heading("Mark"));
        editTools.addView(row(btn("All", v -> { a = 0; b = samples.length; refresh(); }), cropButton, cutButton,
                btn("Silence", v -> edit("Silence", s -> { java.util.Arrays.fill(s, a, b, 0f); return null; }))));
        editTools.addView(heading("Shape"));
        editTools.addView(row(btn("◢ Fade in", v -> edit("Fade in", s -> fade(s, true))),
                btn("◣ Fade out", v -> edit("Fade out", s -> fade(s, false))),
                btn("⇄ Reverse", v -> edit("Reverse", this::reverse))));
        editTools.addView(heading("Volume and pitch"));
        editTools.addView(row(btn("🔉 Quieter", v -> edit("Quieter", s -> gain(s, 0.5f))),
                btn("🔊 Louder", v -> edit("Louder", s -> gain(s, 2f))),
                btn("Max", v -> edit("Max volume", this::normalize))));
        editTools.addView(row(btn("▼ Lower", v -> edit("Lower", s -> pitch(s, -1))),
                btn("▲ Higher", v -> edit("Higher", s -> pitch(s, 1)))));
        editTools.addView(heading("This pad"));
        editTools.addView(row(btn("🎙 Record again", v -> recordAgain()), btn("🗑 Delete", v -> deletePad())));
        TextView editHelp = label("Changes apply to the marked part. Drag on the wave to mark a part, or drag the yellow S and E flags. "
                + "Tap to play from a spot. Pinch to zoom; drag the strip under the wave to move around.", 12);
        editHelp.setAlpha(0.55f);
        editHelp.setPadding(dp(4), dp(8), dp(4), dp(8));
        editTools.addView(editHelp);
        tools.addView(editTools);

        sliceTools = new LinearLayout(this);
        sliceTools.setOrientation(LinearLayout.VERTICAL);
        playWholeButton = btn("▶ Play all", v -> { if (track != null && playWhole) stopPlaying(); else play(0, true); });
        sliceHereButton = btn("✂ Slice here", v -> sliceAtPlayhead());
        sliceHereButton.setTypeface(Typeface.DEFAULT_BOLD);
        sliceTools.addView(heading("Slice while it plays"));
        sliceTools.addView(row(playWholeButton, sliceHereButton));
        sliceTools.addView(heading("Find slices"));
        SeekBar sens = new SeekBar(this);
        sens.setMax(20);
        sens.setProgress(Math.round(sensitivity * 20));
        sens.setProgressTintList(ColorStateList.valueOf(YELLOW));
        sens.setThumbTintList(ColorStateList.valueOf(YELLOW));
        sens.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean user) { sensitivity = p / 20f; }
            @Override public void onStartTrackingTouch(SeekBar s) { }
            @Override public void onStopTrackingTouch(SeekBar s) { autoSlice(false); }
        });
        LinearLayout sensRow = new LinearLayout(this);
        sensRow.setGravity(Gravity.CENTER_VERTICAL);
        sensRow.addView(btn("🥁 By hits", v -> autoSlice(false)), new LinearLayout.LayoutParams(0, dp(50), 1.1f));
        TextView fewer = label("Fewer", 11);
        fewer.setAlpha(0.8f);
        fewer.setPadding(dp(8), 0, 0, 0);
        sensRow.addView(fewer);
        sensRow.addView(sens, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.4f));
        TextView more = label("More", 11);
        more.setAlpha(0.8f);
        sensRow.addView(more);
        sliceTools.addView(sensRow);
        List<View> equal = new ArrayList<>();
        for (int n = 2; n <= padCount; n++) {
            final int pieces = n;
            equal.add(btn(n + " equal", v -> equalSlices(pieces)));
        }
        sliceTools.addView(row(equal.toArray(new View[0])));
        sliceCount = heading("");
        sliceTools.addView(sliceCount);
        mergeButton = btn("⤝ Join with previous", v -> mergeSelected());
        clearButton = btn("Clear", v -> changeCuts("Slices cleared", () -> { cuts.clear(); return true; }));
        sliceTools.addView(row(mergeButton, clearButton));
        sliceTools.addView(heading("Put on pads · tap where slice 1 goes"));
        LinearLayout chipRow = new LinearLayout(this);
        for (int p = 0; p < padCount; p++) {
            final int padIndex = p;
            Button c = btn("", v -> { startPad = padIndex; refresh(); });
            c.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            chips.add(c);
            chipRow.addView(c, new LinearLayout.LayoutParams(0, dp(60), 1));
        }
        sliceTools.addView(chipRow);
        fitNote = label("", 12);
        fitNote.setAlpha(0.65f);
        fitNote.setPadding(dp(4), 0, 0, dp(4));
        sliceTools.addView(fitNote);
        sendButton = btn("", v -> sendToPads());
        sendButton.setTypeface(Typeface.DEFAULT_BOLD);
        sendButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        sliceTools.addView(sendButton, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(58)));
        TextView sliceHelp = label("Tap a slice to hear it. Press and hold on the wave to add a slice line; drag a line to move it. "
                + "Or press Play all and tap ✂ Slice here on each hit.", 12);
        sliceHelp.setAlpha(0.55f);
        sliceHelp.setPadding(dp(4), dp(8), dp(4), dp(8));
        sliceTools.addView(sliceHelp);
        tools.addView(sliceTools);

        setContentView(root);
    }

    // ---------- Closing ----------

    private void cancel() {
        if (!changed) { finish(); return; }
        new AlertDialog.Builder(this)
                .setTitle("Close without saving?")
                .setMessage("Your changes to this sound will be lost.")
                .setPositiveButton("Close without saving", (d, w) -> finish())
                .setNegativeButton("Keep editing", null)
                .show();
    }

    private void save() {
        if (!changed) return;
        stopPlaying();
        try {
            Samples.writeWav(padFile(pad), Samples.toShort(samples, 0, samples.length));
        } catch (IOException e) {
            toast("Couldn't save that sound. Please try again.");
            return;
        }
        finishWith("Sound saved", -1);
    }

    private void finishWith(String message, int record) {
        Intent result = new Intent();
        if (message != null) result.putExtra(EXTRA_MESSAGE, message);
        if (record >= 0) result.putExtra(EXTRA_RECORD, record);
        setResult(RESULT_OK, result);
        finish();
    }

    private void recordAgain() {
        Runnable go = () -> finishWith(null, pad);
        if (!changed) { go.run(); return; }
        new AlertDialog.Builder(this)
                .setTitle("Record a new sound?")
                .setMessage("Your changes to this sound will be lost.")
                .setPositiveButton("Record again", (d, w) -> go.run())
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void deletePad() {
        new AlertDialog.Builder(this)
                .setTitle("Delete the sound on pad " + (pad + 1) + "?")
                .setPositiveButton("Delete", (d, w) -> {
                    stopPlaying();
                    padFile(pad).delete();
                    finishWith("Sound deleted", -1);
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void setSlicing(boolean on) {
        if (on == slicing) return;
        stopPlaying();
        slicing = on;
        if (slicing) {
            if (cuts.isEmpty()) autoSlice(true);
            syncSel();
        } else {
            a = 0; b = samples.length;
        }
        refresh();
    }

    // ---------- Undo ----------

    private Snapshot snapshot() {
        return new Snapshot(samples.clone(), a, b, new ArrayList<>(cuts), sel);
    }

    private void remember(Snapshot before) {
        undo.push(before);
        while (undo.size() > MAX_UNDO) undo.removeLast();
        redo.clear();
        changed = true;
    }

    private void doUndo() {
        if (undo.isEmpty()) return;
        stopPlaying();
        redo.push(snapshot());
        restore(undo.pop());
        showFlash("Undo");
    }

    private void doRedo() {
        if (redo.isEmpty()) return;
        stopPlaying();
        undo.push(snapshot());
        restore(redo.pop());
        showFlash("Redo");
    }

    private void restore(Snapshot s) {
        samples = s.samples; a = s.a; b = s.b; cuts = s.cuts; sel = s.sel;
        changed = true;
        if (viewB > samples.length) { viewA = 0; viewB = samples.length; }
        if (slicing) syncSel();
        refresh();
    }

    // ---------- Editing ----------

    /** A change to the sound: returns a new array, null when changed in place, or NOTHING when nothing was done. */
    private interface Change { float[] apply(float[] s); }
    private static final float[] NOTHING = new float[0];

    private void edit(String name, Change change) {
        if (b <= a) return;
        stopPlaying();
        Snapshot before = snapshot();
        int oldLength = samples.length;
        float[] result = change.apply(samples);
        if (result == NOTHING) return;
        if (result != null) samples = result;
        remember(before);
        a = Math.max(0, Math.min(a, samples.length));
        b = Math.max(a, Math.min(b, samples.length));
        // Slices no longer line up once the sound is a different length
        if (samples.length != oldLength && !cuts.isEmpty()) { cuts.clear(); name += " · slices cleared"; }
        if (viewB > samples.length || viewB - viewA < 16) { viewA = 0; viewB = samples.length; }
        showFlash(name);
        refresh();
    }

    private float[] crop(float[] s) {
        if (a == 0 && b == s.length) return NOTHING;
        float[] out = java.util.Arrays.copyOfRange(s, a, b);
        a = 0; b = out.length;
        viewA = 0; viewB = out.length;
        return out;
    }

    private float[] cutOut(float[] s) {
        if (b - a >= s.length - rate / 100) {
            toast("Mark only part of the sound to cut it out.");
            return NOTHING;
        }
        float[] out = new float[s.length - (b - a)];
        System.arraycopy(s, 0, out, 0, a);
        System.arraycopy(s, b, out, a, s.length - b);
        // A very short dip where the two pieces join, so it doesn't click
        int n = Math.min(Math.min(rate / 500, a), out.length - a);
        for (int i = 0; i < n; i++) {
            out[a - n + i] *= 1f - (float) i / n;
            out[a + i] *= (float) i / n;
        }
        a = 0; b = out.length;
        viewA = 0; viewB = out.length;
        return out;
    }

    private float[] fade(float[] s, boolean in) {
        int n = b - a;
        for (int i = 0; i < n; i++) {
            float t = in ? (float) i / n : 1f - (float) i / n;
            s[a + i] *= t * t;   // curved, sounds smoother than a straight line
        }
        return null;
    }

    private float[] reverse(float[] s) {
        for (int i = a, j = b - 1; i < j; i++, j--) {
            float t = s[i]; s[i] = s[j]; s[j] = t;
        }
        return null;
    }

    private float peakOf(float[] s, int from, int to) {
        float p = 0;
        for (int i = from; i < to; i++) p = Math.max(p, Math.abs(s[i]));
        return p;
    }

    private float[] normalize(float[] s) {
        float p = peakOf(s, a, b);
        if (p < 0.0005f) { toast("That part is silent."); return NOTHING; }
        return gain(s, 0.95f / p);
    }

    private float[] gain(float[] s, float g) {
        for (int i = a; i < b; i++) s[i] = Math.max(-1f, Math.min(1f, s[i] * g));
        return null;
    }

    // Raises or lowers the marked part by a semitone (it gets shorter or longer, like a tape)
    private float[] pitch(float[] s, int semitones) {
        double r = Math.pow(2, semitones / 12.0);
        int len = b - a;
        int n = Math.max(1, (int) Math.round(len / r));
        if (s.length - len + n > rate * MAX_SECONDS) {
            toast("Sounds can be up to " + MAX_SECONDS + " seconds long.");
            return NOTHING;
        }
        float[] out = new float[s.length - len + n];
        System.arraycopy(s, 0, out, 0, a);
        for (int i = 0; i < n; i++) {
            double x = i * r;
            int j = (int) x;
            float f = (float) (x - j);
            float p0 = s[a + Math.min(j, len - 1)];
            float p1 = s[a + Math.min(j + 1, len - 1)];
            out[a + i] = p0 + (p1 - p0) * f;
        }
        System.arraycopy(s, b, out, a + n, s.length - b);
        b = a + n;
        return out;
    }

    // ---------- Slicing ----------

    private int minGap() {
        return rate / 50;   // slices are at least 20 ms long
    }

    private List<int[]> slices() {
        List<int[]> out = new ArrayList<>();
        int from = 0;
        for (int c : cuts) { out.add(new int[]{from, c}); from = c; }
        out.add(new int[]{from, samples.length});
        return out;
    }

    private void syncSel() {
        List<int[]> list = slices();
        sel = Math.max(0, Math.min(sel, list.size() - 1));
        a = list.get(sel)[0];
        b = list.get(sel)[1];
    }

    private int sliceAt(int pos) {
        int k = 0;
        while (k < cuts.size() && pos >= cuts.get(k)) k++;
        return k;
    }

    private interface CutChange { boolean apply(); }

    private void changeCuts(String name, CutChange change) {
        stopPlaying();
        Snapshot before = snapshot();
        if (!change.apply()) return;
        Collections.sort(cuts);
        remember(before);
        syncSel();
        if (name != null) showFlash(name);
        refresh();
    }

    private void addCut(int pos, boolean live) {
        final int p = snapped(pos);
        if (p < minGap() || p > samples.length - minGap()) return;
        for (int c : cuts) if (Math.abs(c - p) < minGap()) return;
        if (cuts.size() >= padCount - 1) {
            toast("That's " + padCount + " slices already — one for each pad.");
            return;
        }
        if (live) {
            // While playing: keep playing, just add the line
            remember(snapshot());
            cuts.add(p);
            Collections.sort(cuts);
            sel = sliceAt(p);
            syncSel();
            showFlash("Slice added");
            refresh();
            return;
        }
        changeCuts("Slice added", () -> { cuts.add(p); sel = sliceAt(p); return true; });
    }

    private void sliceAtPlayhead() {
        if (playhead < 0) { showFlash("Press Play all, then tap on each hit"); return; }
        addCut((int) Math.round(playhead), true);
    }

    private void mergeSelected() {
        if (cuts.isEmpty()) return;
        final int k = sel > 0 ? sel - 1 : 0;
        changeCuts("Slices joined", () -> { cuts.remove(k); sel = k; return true; });
    }

    private void equalSlices(int n) {
        changeCuts(n + " equal slices", () -> {
            cuts.clear();
            for (int k = 1; k < n; k++) cuts.add(snapped((int) ((long) samples.length * k / n)));
            sel = 0;
            return true;
        });
    }

    private void autoSlice(boolean quiet) {
        List<Integer> found = findHits(sensitivity);
        String msg = found.isEmpty() ? "No separate hits found — try More" : "Found " + (found.size() + 1) + " hits";
        if (quiet) {
            cuts = found;
            sel = 0;
            syncSel();
            showFlash(found.isEmpty() ? "Press and hold the wave to add slices" : msg);
            return;
        }
        changeCuts(msg, () -> { cuts = found; sel = 0; return true; });
    }

    // Finds the hits (drum hits, claps, words...) and slices just before each one
    private List<Integer> findHits(float sens) {
        int hop = Math.max(64, rate / 200);
        int frames = samples.length / hop;
        List<Integer> out = new ArrayList<>();
        if (frames < 6) return out;
        // Loudness of each 5 ms frame (log10 of energy, so 1.0 = 10 dB)
        double[] level = new double[frames];
        double loudest = 0;
        for (int f = 0; f < frames; f++) {
            double e = 0;
            for (int i = f * hop; i < (f + 1) * hop; i++) e += samples[i] * samples[i];
            e /= hop;
            loudest = Math.max(loudest, e);
            level[f] = Math.log10(e + 1e-10);
        }
        double floor = Math.log10(loudest + 1e-10) - (2.5 + sens * 2);
        double[] jump = new double[frames];
        for (int f = 4; f < frames; f++) {
            double before = Math.max(level[f - 2], Math.max(level[f - 3], level[f - 4]));
            jump[f] = level[f] > floor ? level[f] - before : 0;
        }
        double need = 1.4 - sens * 1.15;
        int gap = (int) Math.round(rate * (0.12 - sens * 0.07) / hop);
        List<int[]> hits = new ArrayList<>();   // {frame, strength * 1000}
        for (int f = 4; f < frames; f++) {
            if (jump[f] < need) continue;
            boolean top = true;
            for (int d = -3; d <= 3; d++) {
                int g = f + d;
                if (g >= 0 && g < frames && jump[g] > jump[f]) top = false;
            }
            if (top) hits.add(new int[]{f, (int) (jump[f] * 1000)});
        }
        hits.sort((x, y) -> y[1] - x[1]);
        List<Integer> kept = new ArrayList<>();
        for (int[] h : hits) {
            boolean near = false;
            for (int k : kept) if (Math.abs(k - h[0]) < gap) near = true;
            if (!near) kept.add(h[0]);
        }
        // Positions just before each hit, strongest first
        List<Integer> strongest = new ArrayList<>();
        for (int f : kept) {
            int p = snapped(Math.max(0, (f - 1) * hop));
            if (p >= minGap() && p <= samples.length - minGap()) strongest.add(p);
        }
        // If the sound starts with a hit, don't make a near-silent first slice before it
        if (!strongest.isEmpty()) {
            int first = Collections.min(strongest);
            if (peakOf(samples, 0, first) < 0.1f * peakOf(samples, 0, samples.length)) strongest.remove(Integer.valueOf(first));
        }
        // Keep the strongest hits, one slice per pad
        for (int p : strongest) {
            if (out.size() >= padCount - 1) break;
            boolean near = false;
            for (int q : out) if (Math.abs(q - p) < minGap()) near = true;
            if (!near) out.add(p);
        }
        Collections.sort(out);
        return out;
    }

    private void sendToPads() {
        List<int[]> list = slices();
        int fit = Math.min(list.size(), padCount - startPad);
        if (list.size() < 2 || fit <= 0) return;
        List<String> notes = new ArrayList<>();
        StringBuilder replaced = new StringBuilder();
        int replacedCount = 0;
        boolean thisPad = false;
        for (int k = 0; k < fit; k++) {
            int p = startPad + k;
            if (p == pad) thisPad = true;
            else if (padFile(p).exists()) {
                replaced.append(replacedCount++ == 0 ? "" : ", ").append(p + 1);
            }
        }
        if (replacedCount > 0) notes.add((replacedCount > 1 ? "Pads " : "Pad ") + replaced
                + (replacedCount > 1 ? " already have sounds, which" : " already has a sound, which") + " will be replaced.");
        if (thisPad) notes.add("This pad (" + (pad + 1) + ") gets slice " + (pad - startPad + 1) + " in place of the whole sound.");
        if (changed && !thisPad) notes.add("Your other changes to this sound will not be saved.");
        if (fit < list.size()) notes.add("Only " + fit + " of the " + list.size() + " slices fit on the pads.");
        final int count = fit;
        Runnable go = () -> putOnPads(list, count);
        if (notes.isEmpty()) { go.run(); return; }
        new AlertDialog.Builder(this)
                .setTitle("Put the slices on " + padRange(startPad, fit) + "?")
                .setMessage(String.join("\n\n", notes))
                .setPositiveButton("Put on pads", (d, w) -> go.run())
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void putOnPads(List<int[]> list, int fit) {
        stopPlaying();
        try {
            for (int k = 0; k < fit; k++) {
                int[] s = list.get(k);
                short[] pcm = Samples.toShort(samples, s[0], s[1]);
                // A very short fade at each end so the slice doesn't click
                int n = Math.min(rate / 330, pcm.length / 2);
                for (int i = 0; i < n; i++) {
                    pcm[i] = (short) (pcm[i] * i / n);
                    pcm[pcm.length - 1 - i] = (short) (pcm[pcm.length - 1 - i] * i / n);
                }
                Samples.writeWav(padFile(startPad + k), pcm);
            }
        } catch (IOException e) {
            toast("Couldn't save the slices. Please try again.");
            return;
        }
        finishWith(fit > 1 ? "Slices are on " + padRange(startPad, fit) : "Slice is on pad " + (startPad + 1), -1);
    }

    private static String padRange(int start, int n) {
        return n > 1 ? "pads " + (start + 1) + "–" + (start + n) : "pad " + (start + 1);
    }

    // Moves a position to the nearest spot where the wave crosses the middle line, to avoid clicks
    private int snapped(int pos) {
        if (!snap) return pos;
        int reach = rate / 250;
        for (int d = 0; d <= reach; d++) {
            for (int p : new int[]{pos - d, pos + d}) {
                if (p <= 0 || p >= samples.length) return Math.max(0, Math.min(samples.length, p));
                if ((samples[p - 1] <= 0 && samples[p] >= 0) || (samples[p - 1] >= 0 && samples[p] <= 0)) return p;
            }
        }
        return pos;
    }

    // ---------- Playing ----------

    /** Plays the marked part (or slice) from `from` (-1 = its start); whole = the entire sound. */
    private void play(int from, boolean whole) {
        stopPlaying();
        int lo = whole ? 0 : a;
        int hi = whole ? samples.length : (b > a ? b : samples.length);
        int start = from >= lo && from < hi ? from : lo;
        boolean looping = loop && !whole && b > a;
        // A looping track holds the whole marked part; otherwise just what will be heard
        playFrom = looping ? lo : start;
        playLen = hi - playFrom;
        if (playLen < 2) return;
        try {
            track = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                    .setAudioFormat(new AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(rate)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(playLen * 2)
                    .build();
            track.write(Samples.toShort(samples, playFrom, playFrom + playLen), 0, playLen);
            playOffset = start - playFrom;
            if (looping) track.setLoopPoints(0, playLen, -1);
            if (playOffset > 0) track.setPlaybackHeadPosition(playOffset);
            track.play();
        } catch (RuntimeException e) {
            if (track != null) track.release();
            track = null;
            toast("Couldn't play the sound.");
            return;
        }
        playWhole = whole;
        playLooping = looping;
        playhead = start;
        refresh();
        handler.post(playTick);
    }

    private final Runnable playTick = new Runnable() {
        @Override public void run() {
            if (track == null) return;
            int pos = track.getPlaybackHeadPosition();
            if (playLooping) {
                playhead = playFrom + (pos % playLen);
            } else if (pos >= playLen) {
                stopPlaying();
                return;
            } else {
                playhead = playFrom + pos;
            }
            // Follow the playhead when zoomed in
            double w = viewB - viewA;
            if (w < samples.length && (playhead > viewB || playhead < viewA)) {
                viewA = Math.max(0, Math.min(samples.length - w, playhead - w * 0.1));
                viewB = viewA + w;
            }
            redraw();
            handler.postDelayed(this, 16);
        }
    };

    private void stopPlaying() {
        handler.removeCallbacks(playTick);
        if (track == null) return;
        try { track.stop(); } catch (IllegalStateException ignored) { }
        track.release();
        track = null;
        playhead = -1;
        if (wave != null) refresh();
    }

    // ---------- Showing ----------

    private String secs(int n) {
        double s = (double) n / rate;
        return String.format(Locale.ROOT, s < 10 ? "%.3fs" : "%.2fs", s);
    }

    private int sliceColor(int k) {
        int p = startPad + k;
        return p < padCount ? padColor(p) : GREY;
    }

    private void refresh() {
        style(tabEdit, !slicing);
        style(tabSlice, slicing);
        editTools.setVisibility(slicing ? View.GONE : View.VISIBLE);
        sliceTools.setVisibility(slicing ? View.VISIBLE : View.GONE);
        float peak = peakOf(samples, a, b);
        String db = peak > 0 ? String.format(Locale.ROOT, "%.1f dB", 20 * Math.log10(peak)) : "–∞ dB";
        info.setText((slicing ? "Slice " + (sel + 1) + ": " : (a == 0 && b == samples.length ? "Whole sound: " : "Marked: "))
                + secs(a) + " – " + secs(b) + "   ·   " + secs(b - a) + " long   ·   peak " + db
                + "   ·   total " + secs(samples.length));
        boolean playingPart = track != null && !playWhole;
        playButton.setText(playingPart ? "■ Stop" : "▶ Play");
        style(playButton, playingPart);
        style(loopButton, loop);
        style(snapButton, snap);
        undoButton.setEnabled(!undo.isEmpty());
        undoButton.setAlpha(undo.isEmpty() ? 0.35f : 1f);
        redoButton.setEnabled(!redo.isEmpty());
        redoButton.setAlpha(redo.isEmpty() ? 0.35f : 1f);
        saveButton.setEnabled(changed);
        saveButton.setAlpha(changed ? 1f : 0.4f);
        saveButton.setBackgroundTintList(ColorStateList.valueOf(padColor(pad)));
        boolean whole = a == 0 && b == samples.length;
        cropButton.setEnabled(!whole);
        cropButton.setAlpha(whole ? 0.35f : 1f);
        cutButton.setEnabled(!whole);
        cutButton.setAlpha(whole ? 0.35f : 1f);
        if (slicing) showSliceTools();
        redraw();
    }

    private void showSliceTools() {
        List<int[]> list = slices();
        int fit = Math.min(list.size(), padCount - startPad);
        boolean playingAll = track != null && playWhole;
        playWholeButton.setText(playingAll ? "■ Stop" : "▶ Play all");
        style(playWholeButton, playingAll);
        sliceHereButton.setBackgroundTintList(ColorStateList.valueOf(playingAll ? YELLOW : Color.argb(40, 255, 255, 255)));
        sliceHereButton.setTextColor(playingAll ? Color.parseColor("#222222") : Color.argb(120, 255, 255, 255));
        mergeButton.setEnabled(!cuts.isEmpty());
        mergeButton.setAlpha(cuts.isEmpty() ? 0.35f : 1f);
        clearButton.setEnabled(!cuts.isEmpty());
        clearButton.setAlpha(cuts.isEmpty() ? 0.35f : 1f);
        sliceCount.setText(list.size() == 1 ? "ADJUST · NO SLICES YET" : "ADJUST · " + list.size() + " SLICES");
        for (int p = 0; p < chips.size(); p++) {
            Button c = chips.get(p);
            int k = p - startPad;
            boolean gets = k >= 0 && k < list.size();
            boolean has = p == pad || padFile(p).exists();
            String what = gets ? "✂ " + (k + 1) : has ? "♪" : "–";
            String note = gets && has && p != pad ? "\nreplaces" : "";
            c.setText("Pad " + (p + 1) + "\n" + what + note);
            c.setBackgroundTintList(ColorStateList.valueOf(gets ? padColor(p) : Color.argb(30, 255, 255, 255)));
            c.setTextColor(Color.WHITE);
            c.setTypeface(p == startPad ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        }
        sendButton.setEnabled(list.size() >= 2);
        sendButton.setAlpha(list.size() >= 2 ? 1f : 0.4f);
        sendButton.setBackgroundTintList(ColorStateList.valueOf(padColor(pad)));
        sendButton.setTextColor(Color.WHITE);
        sendButton.setText(list.size() < 2 ? "Add slices first"
                : "→ Put " + fit + " slice" + (fit > 1 ? "s" : "") + " on " + padRange(startPad, fit));
        fitNote.setText(fit < list.size()
                ? "Only " + fit + " of " + list.size() + " slices fit from pad " + (startPad + 1) + " — tap an earlier pad."
                : "");
        fitNote.setVisibility(fit < list.size() ? View.VISIBLE : View.GONE);
    }

    private void redraw() {
        wave.invalidate();
        overview.invalidate();
    }

    private void showFlash(String msg) {
        flash.setText(msg);
        flash.animate().cancel();
        flash.setAlpha(1f);
        flash.animate().alpha(0f).setStartDelay(900).setDuration(300).start();
    }

    private void toast(String msg) {
        flash.setText(msg);
        flash.animate().cancel();
        flash.setAlpha(1f);
        flash.animate().alpha(0f).setStartDelay(2200).setDuration(300).start();
    }

    private void zoom(double factor, double around) {
        int len = samples.length;
        double minW = Math.min(len, 64);
        double w = Math.max(minW, Math.min(len, (viewB - viewA) * factor));
        double t = (around - viewA) / (viewB - viewA);
        viewA = Math.max(0, Math.min(len - w, around - t * w));
        viewB = viewA + w;
        redraw();
    }

    // Draws samples from..to across x0..x0+w, centred on mid with half-height amp
    private void drawWave(Canvas c, Paint p, double from, double to, float x0, float w, float mid, float amp, int color) {
        double per = (to - from) / w;
        p.setColor(color);
        p.setStyle(Paint.Style.FILL);
        if (per > 1) {
            for (int x = 0; x < (int) w; x++) {
                int s = (int) (from + x * per);
                int e = Math.min(samples.length, (int) (from + (x + 1) * per));
                float lo = 1, hi = -1;
                for (int i = s; i < e; i++) {
                    float v = samples[i];
                    if (v < lo) lo = v;
                    if (v > hi) hi = v;
                }
                if (hi < lo) continue;
                float y1 = mid - hi * amp, y2 = mid - lo * amp;
                c.drawRect(x0 + x, y1, x0 + x + 1, Math.max(y2, y1 + 1), p);
            }
        } else {
            // Zoomed right in: a line through each sample, with dots when they're far apart
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(dp(1.5f));
            Path path = new Path();
            int s = Math.max(0, (int) Math.floor(from));
            int e = Math.min(samples.length - 1, (int) Math.ceil(to));
            for (int i = s; i <= e; i++) {
                float x = (float) (x0 + (i - from) / per);
                float y = mid - samples[i] * amp;
                if (i == s) path.moveTo(x, y); else path.lineTo(x, y);
            }
            c.drawPath(path, p);
            p.setStyle(Paint.Style.FILL);
            if (per < 0.08) {
                for (int i = s; i <= e; i++) {
                    c.drawCircle((float) (x0 + (i - from) / per), mid - samples[i] * amp, dp(2.5f), p);
                }
            }
        }
    }

    // ---------- The big waveform ----------

    private final class WaveView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final float ruler = dp(26);
        private final float grab = dp(26);
        private final ScaleGestureDetector scaler;
        private String dragging;      // "a", "b", "cut", "new", "pick", or null
        private int dragCut;
        private Snapshot dragBefore;
        private float downX, lastFocus;
        private int downSample;
        private boolean moved, pinching;
        private final Runnable longPress = () -> {
            if (!"pick".equals(dragging) || moved || pinching) return;
            dragging = null;
            performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
            addCut(downSample, false);
        };

        WaveView(Context context) {
            super(context);
            textPaint.setColor(Color.WHITE);
            textPaint.setTextSize(dp(11));
            scaler = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
                @Override public boolean onScaleBegin(ScaleGestureDetector d) {
                    pinching = true;
                    lastFocus = d.getFocusX();
                    cancelDrag();
                    return true;
                }
                @Override public boolean onScale(ScaleGestureDetector d) {
                    // Zoom with the fingers' spread, and move with their middle
                    double w = viewB - viewA;
                    double shift = (lastFocus - d.getFocusX()) / getWidth() * w;
                    lastFocus = d.getFocusX();
                    viewA = Math.max(0, Math.min(samples.length - w, viewA + shift));
                    viewB = viewA + w;
                    zoom(1 / d.getScaleFactor(), sampleAt(d.getFocusX()));
                    return true;
                }
            });
        }

        private double xOf(double sample) {
            return (sample - viewA) / (viewB - viewA) * getWidth();
        }

        private int sampleAt(float x) {
            x = Math.max(0, Math.min(getWidth(), x));
            return (int) Math.round(viewA + x / getWidth() * (viewB - viewA));
        }

        // The marker under a finger: "a"/"b" when editing, or a cut number when slicing
        private Object markerNear(float x, float y) {
            float reach = y < ruler * 1.6f ? grab * 1.4f : grab;
            if (slicing) {
                int best = -1;
                float bestD = reach + 1;
                for (int k = 0; k < cuts.size(); k++) {
                    float d = (float) Math.abs(x - xOf(cuts.get(k)));
                    if (d < bestD) { best = k; bestD = d; }
                }
                return best >= 0 ? best : null;
            }
            float da = (float) Math.abs(x - xOf(a)), db = (float) Math.abs(x - xOf(b));
            if (Math.min(da, db) > reach) return null;
            return da <= db ? "a" : "b";
        }

        private void cancelDrag() {
            removeCallbacks(longPress);
            if ("cut".equals(dragging) && moved && dragBefore != null) restore(dragBefore);
            dragging = null;
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            scaler.onTouchEvent(e);
            int action = e.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                pinching = false;
                getParent().requestDisallowInterceptTouchEvent(true);
                downX = e.getX();
                downSample = sampleAt(downX);
                moved = false;
                Object m = markerNear(e.getX(), e.getY());
                if (slicing) {
                    if (m != null) {
                        dragging = "cut";
                        dragCut = (Integer) m;
                        dragBefore = snapshot();
                    } else {
                        dragging = "pick";
                        postDelayed(longPress, 450);
                    }
                } else {
                    dragging = m != null ? (String) m : "new";
                }
                return true;
            }
            if (pinching || dragging == null) {
                if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) pinching = false;
                return true;
            }
            if (action == MotionEvent.ACTION_POINTER_DOWN) {
                cancelDrag();
                return true;
            }
            if (action == MotionEvent.ACTION_MOVE) {
                if (!moved && Math.abs(e.getX() - downX) < dp(8)) return true;
                if (!moved) { moved = true; removeCallbacks(longPress); }
                int at = sampleAt(e.getX());
                switch (dragging) {
                    case "cut": {
                        if (track != null) stopPlaying();
                        int lo = (dragCut > 0 ? cuts.get(dragCut - 1) : 0) + minGap();
                        int hi = (dragCut < cuts.size() - 1 ? cuts.get(dragCut + 1) : samples.length) - minGap();
                        cuts.set(dragCut, Math.max(lo, Math.min(hi, at)));
                        syncSel();
                        break;
                    }
                    case "a": a = Math.min(at, b); break;
                    case "b": b = Math.max(at, a); break;
                    case "new":
                        a = Math.min(downSample, at);
                        b = Math.max(downSample, at);
                        break;
                    default: return true;
                }
                refresh();
                return true;
            }
            if (action == MotionEvent.ACTION_UP) {
                removeCallbacks(longPress);
                String d = dragging;
                dragging = null;
                switch (d) {
                    case "pick":
                        if (!moved) {
                            // A tap: choose that slice and play it
                            sel = sliceAt(sampleAt(e.getX()));
                            syncSel();
                            play(-1, false);
                        }
                        break;
                    case "cut":
                        if (moved) {
                            cuts.set(dragCut, snapped(cuts.get(dragCut)));
                            remember(dragBefore);
                            syncSel();
                            refresh();
                        }
                        break;
                    case "new":
                        if (!moved) { play(sampleAt(e.getX()), false); break; }
                        // fall through: tidy up the new mark
                    default:
                        a = snapped(a);
                        b = Math.max(a, snapped(b));
                        if (b - a < 2) { a = 0; b = samples.length; }
                        refresh();
                }
                return true;
            }
            if (action == MotionEvent.ACTION_CANCEL) cancelDrag();
            return true;
        }

        private void flag(Canvas c, float x, String text, int color, boolean right) {
            paint.setColor(color);
            paint.setStyle(Paint.Style.FILL);
            textPaint.setTypeface(Typeface.DEFAULT_BOLD);
            float tw = Math.max(dp(18), textPaint.measureText(text) + dp(10));
            Path p = new Path();
            p.moveTo(x, 0);
            p.lineTo(right ? x - tw : x + tw, 0);
            p.lineTo(right ? x - tw : x + tw, ruler * 0.62f);
            p.lineTo(x, ruler);
            p.close();
            c.drawPath(p, paint);
            textPaint.setColor(Color.parseColor("#222222"));
            c.drawText(text, right ? x - tw + dp(5) : x + dp(5), ruler * 0.45f, textPaint);
            textPaint.setColor(Color.WHITE);
            textPaint.setTypeface(Typeface.DEFAULT);
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight();
            if (w <= 0 || samples == null) return;
            float top = ruler, waveH = h - ruler;
            float mid = top + waveH / 2, amp = waveH / 2 - dp(6);
            c.drawColor(WAVE_BG);

            // Ruler with time labels
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(RULER_BG);
            c.drawRect(0, 0, w, ruler, paint);
            double step = niceStep((viewB - viewA) / rate / w * dp(80));
            for (double t = Math.ceil(viewA / rate / step) * step; t * rate <= viewB; t += step) {
                float x = (float) xOf(t * rate);
                paint.setColor(Color.argb(20, 255, 255, 255));
                c.drawRect(x, top, x + 1, h, paint);
                paint.setColor(Color.argb(140, 255, 255, 255));
                c.drawRect(x, ruler - dp(6), x + 1, ruler, paint);
                int decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
                c.drawText(String.format(Locale.ROOT, "%." + decimals + "fs", t), x + dp(4), ruler * 0.62f, textPaint);
            }
            // Level lines
            paint.setColor(Color.argb(46, 255, 255, 255));
            c.drawRect(0, mid, w, mid + 1, paint);
            paint.setColor(Color.argb(15, 255, 255, 255));
            c.drawRect(0, mid - amp / 2, w, mid - amp / 2 + 1, paint);
            c.drawRect(0, mid + amp / 2, w, mid + amp / 2 + 1, paint);

            float xa = (float) xOf(a), xb = (float) xOf(b);
            paint.setColor(Color.argb(15, 255, 255, 255));
            c.drawRect(Math.max(0, xa), top, Math.min(w, xb), h, paint);

            if (slicing) {
                List<int[]> list = slices();
                for (int k = 0; k < list.size(); k++) {
                    float x1 = Math.max(0, (float) xOf(list.get(k)[0])), x2 = Math.min(w, (float) xOf(list.get(k)[1]));
                    if (x2 <= x1) continue;
                    c.save();
                    c.clipRect(x1, top, x2, h);
                    drawWave(c, paint, viewA, viewB, 0, w, mid, amp, sliceColor(k));
                    c.restore();
                }
            } else {
                drawWave(c, paint, viewA, viewB, 0, w, mid, amp, padColor(pad));
            }

            // Outside the marked part (or chosen slice) is dimmed
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(Color.argb(slicing ? 115 : 150, 15, 20, 23));
            if (xa > 0) c.drawRect(0, top, Math.min(w, xa), h, paint);
            if (xb < w) c.drawRect(Math.max(0, xb), top, w, h, paint);

            if (slicing) {
                List<int[]> list = slices();
                for (int k = 0; k < list.size(); k++) {
                    float sx = (float) xOf(list.get(k)[0]);
                    if (sx < -dp(40) || sx > w + grab) continue;
                    boolean lit = "cut".equals(dragging) && dragCut == k - 1;
                    if (k > 0) {
                        paint.setColor(lit ? Color.WHITE : Color.argb(205, 255, 255, 255));
                        c.drawRect(sx - dp(1), 0, sx + dp(1), h, paint);
                    }
                    int fc = lit || k == sel ? Color.WHITE : sliceColor(k) == GREY ? Color.parseColor("#90A4AE") : YELLOW;
                    flag(c, Math.max(0, sx), String.valueOf(k + 1), fc, false);
                }
            } else {
                for (int m = 0; m < 2; m++) {
                    float mx = m == 0 ? xa : xb;
                    if (mx < -grab || mx > w + grab) continue;
                    boolean lit = (m == 0 ? "a" : "b").equals(dragging);
                    paint.setColor(lit ? Color.WHITE : YELLOW);
                    c.drawRect(mx - dp(1), 0, mx + dp(1), h, paint);
                    flag(c, mx, m == 0 ? "S" : "E", lit ? Color.WHITE : YELLOW, m == 1);
                }
                // Slices made on the Slice tab show faintly
                paint.setColor(Color.argb(64, 255, 255, 255));
                for (int cut : cuts) {
                    float cx = (float) xOf(cut);
                    c.drawRect(cx, top, cx + 1, h, paint);
                }
            }

            if (playhead >= 0) {
                float px = (float) xOf(playhead);
                paint.setColor(Color.WHITE);
                c.drawRect(px - dp(1), top, px + dp(1), h, paint);
            }
        }

        private double niceStep(double want) {
            for (double s : new double[]{0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10}) {
                if (s >= want) return s;
            }
            return 10;
        }
    }

    // ---------- The strip showing the whole sound ----------

    private final class OverviewView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        OverviewView(Context context) {
            super(context);
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            int action = e.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_MOVE) {
                getParent().requestDisallowInterceptTouchEvent(true);
                double at = e.getX() / getWidth() * samples.length;
                double w = viewB - viewA;
                if (w >= samples.length) {
                    // Showing everything: zoom in a bit around the touched spot
                    w = samples.length / 4.0;
                }
                viewA = Math.max(0, Math.min(samples.length - w, at - w / 2));
                viewB = viewA + w;
                redraw();
            }
            return true;
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight();
            if (w <= 0 || samples == null) return;
            c.drawColor(RULER_BG);
            int len = samples.length;
            if (slicing) {
                List<int[]> list = slices();
                for (int k = 0; k < list.size(); k++) {
                    c.save();
                    c.clipRect((float) list.get(k)[0] / len * w, 0, (float) list.get(k)[1] / len * w, h);
                    drawWave(c, paint, 0, len, 0, w, h / 2, h / 2 - dp(2), sliceColor(k));
                    c.restore();
                }
            } else {
                drawWave(c, paint, 0, len, 0, w, h / 2, h / 2 - dp(2), padColor(pad));
            }
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(Color.argb(140, 15, 20, 23));
            c.drawRect(0, 0, (float) a / len * w, h, paint);
            c.drawRect((float) b / len * w, 0, w, h, paint);
            paint.setColor(Color.argb(150, 255, 255, 255));
            for (int cut : cuts) {
                float x = (float) cut / len * w;
                c.drawRect(x, 0, x + 1, h, paint);
            }
            if (viewB - viewA < len) {
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(dp(1.5f));
                paint.setColor(Color.WHITE);
                c.drawRect((float) (viewA / len * w), dp(1), (float) Math.max(viewA / len * w + dp(4), viewB / len * w), h - dp(1), paint);
                paint.setStyle(Paint.Style.FILL);
            }
            if (playhead >= 0) {
                paint.setColor(Color.WHITE);
                float x = (float) (playhead / len * w);
                c.drawRect(x, 0, x + dp(1), h, paint);
            }
        }
    }
}
