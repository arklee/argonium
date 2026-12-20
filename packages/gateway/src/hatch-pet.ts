// Embedded so packaged gateways need neither a writable skills directory nor a separate asset.
export const hatchPet = {
	skill: {
		name: "hatch-pet",
		path: "builtin:hatch-pet",
		description: "Create an animated Argonium desktop pet skin (.argonpet) from a description or reference art.",
		disableModelInvocation: true,
	},
	body: `Create an importable Argonium pet skin, not an extension. Work in a new output folder in the workspace. Don't overwrite existing art. If there is no brief or reference, ask what the pet should look like.

Use supplied artwork when accessible, or draw original self-contained animated SVGs with CSS keyframes. Keep a consistent silhouette, palette, baseline and transparent canvas (e.g. width and height 128, viewBox 0 0 128 128). Check readability at 96px and leave margin for movement. No scripts, external resources or background. Don't assume a chat image was saved to disk.

Create pet.json and the images it references. Example:
{"version":1,"name":"Pip","size":{"width":96,"height":96},"states":{"idle":"idle.svg","sleep":"sleep.svg","working":"working.svg","attention":"attention.svg","done":"done.svg","error":"error.svg","drag":"drag.svg","poke":"poke.svg"}}
Only idle is required; omit unavailable states, which fall back to idle. Aim for all eight: quiet idle, sleeping, sustained work, a clear request for input, success, failure, being carried, and a quick tap reaction (600 ms). Make attention visibly different from done even without color. PNG, animated GIF and WebP also work. Never put buttons or approval logic inside the artwork.

Zip only pet.json and its referenced images at archive root into <name>.argonpet (standard ZIP stored or deflated, no encryption). Keep under 10 MiB zipped, 32 MiB unpacked, 64 files, 8 MiB per image, 1 MiB per SVG or JSON, 4096 px per side. Reopen the archive, parse the manifest, check idle and every filename, validate image contents and preview if possible. Report the output path, checks and any missing states. Tell the user to import it in Settings → Pet → Look on their client and preview the states there. Do not claim to install it.`,
};
