// Markdown from the model is untrusted: an image would make the browser fetch
// whatever address the text names. No image is rendered, none is loaded.

export const NO_IMAGES = { img: () => null };
