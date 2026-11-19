package app.fuel.diary;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

public final class MealPhotoProvider extends ContentProvider {
    private static final String AUTHORITY = "app.fuel.diary.photos";

    static Uri allocate(Context context) throws IOException {
        File directory = new File(context.getCacheDir(), "meal-captures");
        if (!directory.isDirectory() && !directory.mkdir()) throw new IOException("Camera cache is unavailable");
        File[] expired = directory.listFiles((parent, name) -> name.matches("meal-[0-9]+\\.jpg"));
        if (expired != null) {
            long cutoff = System.currentTimeMillis() - 86_400_000L;
            for (File file : expired) if (file.lastModified() < cutoff) file.delete();
        }
        File output = File.createTempFile("meal-", ".jpg", directory);
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(output.getName()).build();
    }

    @Override
    public boolean onCreate() { return true; }

    private File target(Uri uri) {
        String name = uri.getLastPathSegment();
        if (!AUTHORITY.equals(uri.getAuthority()) || uri.getPathSegments().size() != 1
                || name == null || !name.matches("meal-[0-9]+\\.jpg")) throw new SecurityException("Unknown camera capture");
        return new File(new File(getContext().getCacheDir(), "meal-captures"), name);
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = target(uri);
        int access = switch (mode) {
            case "r" -> ParcelFileDescriptor.MODE_READ_ONLY;
            case "w", "wt" -> ParcelFileDescriptor.MODE_WRITE_ONLY | ParcelFileDescriptor.MODE_TRUNCATE;
            case "rw" -> ParcelFileDescriptor.MODE_READ_WRITE;
            case "rwt" -> ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_TRUNCATE;
            default -> throw new FileNotFoundException("Unsupported camera access");
        };
        return ParcelFileDescriptor.open(file, access);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sortOrder) {
        File file = target(uri);
        String[] columns = projection == null ? new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE } : projection;
        MatrixCursor result = new MatrixCursor(columns, 1);
        Object[] row = new Object[columns.length];
        for (int i = 0; i < columns.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) row[i] = file.getName();
            if (OpenableColumns.SIZE.equals(columns[i])) row[i] = file.length();
        }
        result.addRow(row);
        return result;
    }

    @Override public String getType(Uri uri) { target(uri); return "image/jpeg"; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
