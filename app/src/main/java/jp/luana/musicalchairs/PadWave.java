package jp.luana.musicalchairs;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;

import java.io.File;

/** The little waveform drawn faintly across a sound pad. */
final class PadWave extends Drawable {
    private static final int BARS = 64;
    private final float[] peaks = new float[BARS];
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final int insetX, insetY;

    private PadWave(short[] pcm, int insetX, int insetY) {
        this.insetX = insetX;
        this.insetY = insetY;
        paint.setColor(Color.argb(95, 255, 255, 255));
        int per = Math.max(1, pcm.length / BARS);
        for (int k = 0; k < BARS; k++) {
            int peak = 0;
            int end = Math.min(pcm.length, (k + 1) * per);
            for (int i = k * per; i < end; i++) peak = Math.max(peak, Math.abs(pcm[i]));
            peaks[k] = peak / 32768f;
        }
    }

    /** The waveform of a saved pad sound, or null if the file can't be read. */
    static PadWave of(File file, int insetX, int insetY) {
        short[] pcm = Samples.readWav(file);
        return pcm == null || pcm.length == 0 ? null : new PadWave(pcm, insetX, insetY);
    }

    @Override
    public void draw(Canvas c) {
        Rect r = getBounds();
        float left = r.left + insetX, w = r.width() - 2f * insetX;
        float mid = r.exactCenterY(), amp = r.height() / 2f - insetY;
        if (w <= 0 || amp <= 0) return;
        float bw = w / BARS;
        for (int k = 0; k < BARS; k++) {
            float h = Math.max(1.5f, peaks[k] * amp);
            c.drawRect(left + k * bw, mid - h, left + (k + 1) * bw - Math.min(1f, bw * 0.2f), mid + h, paint);
        }
    }

    @Override public void setAlpha(int alpha) { paint.setAlpha(alpha * 95 / 255); }
    @Override public void setColorFilter(ColorFilter cf) { paint.setColorFilter(cf); }
    @Override public int getOpacity() { return PixelFormat.TRANSLUCENT; }
}
