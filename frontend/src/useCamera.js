import { useCallback, useEffect, useRef, useState } from "react";

export function useCamera() {
  const video = useRef(null);
  const stream = useRef(null);
  const requestId = useRef(0);
  const [camera, setCamera] = useState("off");
  const [cameraError, setCameraError] = useState("");

  const stop = useCallback(() => {
    requestId.current += 1;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setCamera("off");
    setCameraError("");
  }, []);

  const start = useCallback(async () => {
    stop();
    const attempt = requestId.current;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access is unavailable on this device. You can choose a photo instead.");
      setCamera("starting");
      const selected = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
        audio: false,
      });
      if (requestId.current !== attempt) {
        selected.getTracks().forEach((track) => track.stop());
        return false;
      }
      stream.current = selected;
      if (video.current) {
        video.current.srcObject = selected;
        await video.current.play();
      }
      if (requestId.current !== attempt) return false;
      setCamera("on");
      selected.getVideoTracks().forEach((track) => track.addEventListener("ended", stop, { once: true }));
      return true;
    } catch (error) {
      if (requestId.current !== attempt) return false;
      stop();
      setCameraError(error.name === "NotAllowedError"
        ? "Camera access was blocked. Allow it in this site’s browser settings or choose a photo."
        : error.name === "NotFoundError" ? "No camera was found. Choose a photo instead." : error.message);
      return false;
    }
  }, [stop]);

  useEffect(() => () => {
    requestId.current += 1;
    stream.current?.getTracks().forEach((track) => track.stop());
  }, []);

  return { video, camera, cameraError, start, stop };
}
