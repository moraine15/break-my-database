# One drawing for the build and the canvas

21 December 2026

The same trace is drawn twice. The build writes it into the pages as SVG, which needs no script. The Lab draws it anew many times a second while a run plays, and does that on a canvas. Two pieces of drawing code would sooner or later draw two different pictures.

Both start from `src/picture`. `model.ts` turns trace events into lanes, lines and bars, whether they come all at once or as they happen. `geometry.ts` lays those out and gives one path for each kind of mark, as the text an SVG path takes. The page's component prints that text; `lab/canvas.ts` hands the same text to the canvas.

The look is in the stylesheet alone, by class. A canvas has no classes, so `lab/canvas.ts` puts a hidden sample of each kind of mark beside the picture and reads the colour, width, dash and font the browser computed for it. A colour changed in the stylesheet changes in both.

The cost: the canvas builds its paths from text at every drawing. The look of a mark is read when the picture starts, and again when the system's colours change. A style that depends on anything else that changes later, such as the width of the window, would not reach the canvas.
