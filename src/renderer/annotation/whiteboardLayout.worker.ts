import type { PixelRect } from "../../../lib/annotation";
import {
    planWhiteboardRects,
    refineWhiteboardRects,
    type WhiteboardDetection,
    whiteboardRects,
} from "../../../lib/whiteboard";

export type LayoutRequest = {
    result: WhiteboardDetection;
    image: ImageData;
    width: number;
    height: number;
    maxRects: number;
};

function layout({ result, image, width, height, maxRects }: LayoutRequest) {
    const candidates = whiteboardRects(result.rects, maxRects, width, height);
    if (result.protected === undefined)
        return refineWhiteboardRects(
            candidates,
            image,
            width,
            height,
            (result.unprotected || []).map((r) => ({
                x: r.x * width,
                y: r.y * height,
                width: r.width * width,
                height: r.height * height,
            })),
            maxRects,
        );
    return planWhiteboardRects(
        whiteboardRects(result.protected, 32, width, height, 0),
        image,
        width,
        height,
        maxRects,
        whiteboardRects(result.unprotected || [], 20, width, height, 0),
        result.contentRegions === undefined
            ? undefined
            : whiteboardRects(result.contentRegions, 64, width, height, 0),
        result.solid === undefined
            ? undefined
            : whiteboardRects(result.solid, 32, width, height, 0),
    );
}

self.onmessage = ({ data }: MessageEvent<LayoutRequest>) => {
    const rects: PixelRect[] = layout(data);
    self.postMessage(rects);
};
