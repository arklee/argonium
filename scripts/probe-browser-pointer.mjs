// macOS, Bun 1.5+. A local fixture only: no Chrome profile, network, model or screen capture.
import assert from "node:assert/strict";
import { annotation } from "../packages/web/src/lib/skydive-commands.ts";

const html = await Bun.file(new URL("../docs/browser-pointer.html", import.meta.url)).text();
const url = `data:text/html;charset=utf-8;base64,${Buffer.from(html).toString("base64")}`;
const view = new Bun.WebView({ backend: "webkit", width: 820, height: 820 });

async function waitFor(condition) {
	const until = Date.now() + 6000;
	while (!(await view.evaluate(condition))) {
		if (Date.now() > until) throw new Error(`Timed out: ${condition}`);
		await Bun.sleep(50);
	}
}

async function guide() {
	await view.click("#run");
	await waitFor('!document.querySelector("#grant").disabled');
	assert.deepEqual(await view.evaluate("window.hits"), []);
}

try {
	await view.navigate(url);
	await view.evaluate(`(() => {
		window.hits = [];
		document.querySelector("#list").addEventListener("click", e => {
			window.hits.push([e.target.id, e.isTrusted]);
		});
		return true;
	})()`);
	await guide();
	await view.click("#grant");
	await waitFor('document.querySelector("#mountain").getAttribute("aria-pressed") === "true"');
	assert.deepEqual(await view.evaluate("window.hits"), [["mountain", false]]);
	await waitFor('!document.querySelector("#direct").disabled');
	await view.click("#direct");
	assert.equal(await view.evaluate('document.querySelector("#stage").innerText'), "已收藏");
	assert.deepEqual(await view.evaluate("window.hits"), [["mountain", false]]);
	await view.click("#reset");
	await view.evaluate("window.hits = []");
	await guide();
	await view.click("#grant");
	await view.click("#swap");
	await Bun.sleep(2200);
	assert.deepEqual(await view.evaluate("window.hits"), []);
	assert.match(await view.evaluate('document.querySelector("#stage").innerText'), /已取消/);

	await view.click("#direct");
	await waitFor('document.querySelector("#stage").innerText.includes("等待执行")');
	await view.press("Escape");
	await Bun.sleep(2200);
	assert.deepEqual(await view.evaluate("window.hits"), []);
	assert.match(await view.evaluate('document.querySelector("#stage").innerText'), /接管/);
	console.log("Guide only, single simulated click, reordered rows and Esc: passed");

	// A synthetic model box in 2x picture pixels, not a live Skydive response.
	// Resolve the box against the content area, not against the entire app window.
	await view.resize(375, 820);
	await guide();
	const { frame, box, left, top, width, height } = await view.evaluate(`(() => {
		const p = document.querySelector("#page").getBoundingClientRect();
		const b = document.querySelector("#mountain").getBoundingClientRect();
		return {
			left: p.left, top: p.top, width: p.width, height: p.height,
			frame: {width: p.width * 2, height: p.height * 2},
			box: {type:"computer.box", from:[2*(b.left-p.left),2*(b.top-p.top)], to:[2*(b.right-p.left),2*(b.bottom-p.top)]}
		};
	})()`);
	const mark = annotation("fixture", box, frame);
	assert.equal(mark?.kind, "box");
	const x = Math.round(left + ((mark.from.x + mark.to.x) / 2) * width);
	const y = Math.round(top + ((mark.from.y + mark.to.y) / 2) * height);
	assert.equal(await view.evaluate(`document.elementFromPoint(${x},${y})?.id`), "mountain");
	// Simulate the human taking over by clicking through the pointer overlay.
	await view.click(x, y);
	assert.deepEqual(await view.evaluate("window.hits"), [["mountain", true]]);
	assert.equal(await view.evaluate('document.querySelector("#grant").disabled'), true);
	console.log("Narrow viewport, synthetic box, WebKit coordinate click and takeover: passed", { x, y });
} finally {
	view.close();
}
