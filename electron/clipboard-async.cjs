// Promise-based clipboard helpers for the main process.
//
// Electron 44 replaced the synchronous clipboard API (readText, readImage,
// writeImage, availableFormats, readBuffer…) with an async one modeled on the
// W3C Clipboard API (read/write with ClipboardItem). Every main-process call
// goes through these helpers, which use the async API when it exists and the
// old one otherwise, so the code runs on both.
//
// Raw OS formats (e.g. the "ExcludeClipboardContentFromMonitorProcessing"
// marker set by password managers) appear in the async API as
// `electron application/osclipboard;format="…"`, so format-name checks keep
// working on the strings returned by formats().

/** Format set by password managers so that no history records the content. */
function isConfidentialFormat(format) {
  return /concealed|transient|password|viewer\s*ignore|excludeclipboardcontent/i.test(String(format || ""));
}

// Writes made by this process, by clipboard, whichever helper made them.
const writeCounts = new WeakMap();

function createClipboardApi({ clipboard, nativeImage, ClipboardItem }) {
  const modern = typeof clipboard.read === "function" && typeof clipboard.availableFormats !== "function";
  const writes = () => writeCounts.get(clipboard) || 0;
  const countWrite = () => writeCounts.set(clipboard, writes() + 1);

  async function readItems() {
    try {
      return (await clipboard.read()) || [];
    } catch {
      return [];
    }
  }

  async function blobToBuffer(blob) {
    return Buffer.from(await blob.arrayBuffer());
  }

  return {
    modern,

    /** Changes with every write made by this process. */
    writes,

    /** All MIME types / raw formats currently on the clipboard. */
    async formats() {
      if (!modern) {
        try {
          return clipboard.availableFormats() || [];
        } catch {
          return [];
        }
      }
      const out = new Set();
      for (const item of await readItems()) for (const t of item.types || []) out.add(t);
      return Array.from(out);
    },

    async readText() {
      try {
        return String((modern ? await clipboard.readText() : clipboard.readText()) || "");
      } catch {
        return "";
      }
    },

    async writeText(text) {
      const value = String(text ?? "");
      countWrite();
      if (modern) await clipboard.writeText(value);
      else clipboard.writeText(value);
    },

    /** NativeImage of the clipboard image, or null when there is none. */
    async readImage() {
      if (!modern) {
        try {
          const img = clipboard.readImage();
          return img && !img.isEmpty() ? img : null;
        } catch {
          return null;
        }
      }
      for (const item of await readItems()) {
        const type = (item.types || []).find((t) => /^image\/(png|jpeg|jpg|webp|gif|bmp)$/i.test(t));
        if (!type) continue;
        try {
          const img = nativeImage.createFromBuffer(await blobToBuffer(await item.getType(type)));
          if (img && !img.isEmpty()) return img;
        } catch {}
      }
      return null;
    },

    async writeImage(img) {
      if (!img || img.isEmpty()) return;
      countWrite();
      if (!modern) {
        clipboard.writeImage(img);
        return;
      }
      await clipboard.write([
        new ClipboardItem({ "image/png": new Blob([img.toPNG()], { type: "image/png" }) }),
      ]);
    },

    /** Raw bytes for one MIME type, or an empty Buffer. */
    async readBuffer(mime) {
      if (!modern) {
        try {
          return clipboard.readBuffer(mime) || Buffer.alloc(0);
        } catch {
          return Buffer.alloc(0);
        }
      }
      for (const item of await readItems()) {
        if (!(item.types || []).includes(mime)) continue;
        try {
          return await blobToBuffer(await item.getType(mime));
        } catch {}
      }
      return Buffer.alloc(0);
    },

    clear() {
      countWrite();
      try {
        clipboard.clear();
      } catch {}
    },

    /**
     * Everything on the clipboard, to be put back later with restore().
     * readable: false when another program holds the clipboard.
     * confidential: true when a password manager marked the content.
     * complete: false when a format could not be read (always so with the old
     * API, which only gives text or an image back).
     */
    async snapshot() {
      if (!modern) {
        const confidential = (await this.formats()).some(isConfidentialFormat);
        return { readable: true, complete: false, confidential, items: null, text: await this.readText(), image: await this.readImage() };
      }
      let read = null;
      for (let attempt = 0; attempt < 4 && !read; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 40));
        try {
          read = (await clipboard.read()) || [];
        } catch {}
      }
      if (!read) return { readable: false, complete: false, confidential: false, items: [], text: "", image: null };
      const confidential = read.some((item) => (item.types || []).some(isConfidentialFormat));
      let complete = true;
      const items = [];
      for (const item of read) {
        const kept = {};
        for (const type of item.types || []) {
          try {
            const data = await item.getType(type);
            // The bytes are taken now: once the clipboard changes, the blob may be empty.
            kept[type] = data && typeof data.arrayBuffer === "function" ? new Blob([await blobToBuffer(data)], { type }) : data;
          } catch {
            complete = false;
          }
        }
        if (Object.keys(kept).length) items.push(kept);
      }
      return { readable: true, complete, confidential, items, text: await this.readText(), image: null };
    },

    /**
     * Puts a snapshot back. When some of it cannot be written, the text alone is; content
     * marked confidential whose marker would be lost is cleared instead. True when all is back.
     */
    async restore(snap) {
      countWrite();
      if (snap.items && (snap.complete || !snap.confidential)) {
        try {
          if (snap.items.length) await clipboard.write(snap.items.map((it) => new ClipboardItem(it)));
          else clipboard.clear();
          return snap.complete;
        } catch {}
      }
      try {
        if (snap.confidential) clipboard.clear();
        else if (snap.image) await this.writeImage(snap.image);
        else if (snap.text) await this.writeText(snap.text);
        else clipboard.clear();
      } catch {}
      return false;
    },
  };
}

module.exports = { createClipboardApi, isConfidentialFormat };
