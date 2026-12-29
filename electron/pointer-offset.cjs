"use strict";

/**
 * Distance between the pointer and the start of the gesture, in the pixels of the wheel page.
 * The Windows and Linux programs count screen pixels, which the page draws `scaleFactor` times
 * larger. macOS gives positions and moves in points: the unit of the page, at every scale.
 *
 * @param msg message of the native program (dx, dy)
 * @param live distance measured from the pointer itself, used when the program sent none
 * @param useNative false once the wheel is locked: the real pointer moves again
 */
function gestureOffset(msg, { live, scaleFactor = 1, useNative = true, platform = process.platform }) {
  const unit = platform === "darwin" ? 1 : scaleFactor || 1;
  const axis = (sent, measured) => (useNative && typeof sent === "number" ? sent / unit : measured);
  return { dx: axis(msg.dx, live.dx), dy: axis(msg.dy, live.dy) };
}

module.exports = { gestureOffset };
