'use strict';
// What is switched off in the browser engine before the first window opens (main.js calls this once, before the app is ready).
//
// CompositeClipPathAnimation: Chromium hands a running clip-path animation to the compositor. When such an animation is replaced, cancelled or
// loses its element at the wrong moment, the page's process stops on a check of its own (clip_path_clipper.cc, seen with Electron 45.2.3) and the
// person sees the whole window go blank and load again. The pages here move clip-path all the time (steady.js, isle.js, side-rail.css). Without it
// the same animations are drawn by the page itself. Before taking this out after an Electron upgrade: test/clip-path-e2e.js without the switch.
const OFF = ['CompositeClipPathAnimation'];

function prepare(app) { app.commandLine.appendSwitch('disable-blink-features', OFF.join(',')); }

module.exports = { prepare, OFF };
