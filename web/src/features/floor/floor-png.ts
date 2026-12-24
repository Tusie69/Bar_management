// The interactive map pans a single SVG group. Export in floor coordinates so
// scrolling and zoom never crop tables, and controls stay outside the picture.
function addBarGuests(plan: SVGSVGElement, group: SVGGElement, copy: SVGSVGElement) {
  const list = plan.parentElement?.querySelector<HTMLElement>('[data-testid="bar-guest-list"]')
  const matrix = group.getScreenCTM()
  if (!list || !matrix || !matrix.a) return
  const box = list.getBoundingClientRect()
  const inverse = matrix.inverse()
  const origin = new DOMPoint(box.left, box.top).matrixTransform(inverse)
  const panel = document.createElementNS(plan.namespaceURI!, "svg")
  panel.setAttribute("x", String(origin.x))
  panel.setAttribute("y", String(origin.y))
  panel.setAttribute("width", String(box.width / matrix.a))
  panel.setAttribute("height", String(box.height / matrix.a))
  panel.setAttribute("overflow", "hidden")
  copy.append(panel)
  const background = document.createElementNS(plan.namespaceURI!, "rect")
  background.setAttribute("width", "100%")
  background.setAttribute("height", "100%")
  background.setAttribute("fill", getComputedStyle(list).backgroundColor)
  panel.append(background)

  // The guest panel lives outside the SVG. Keep visible text in its current
  // position without embedding HTML (foreignObject taints canvases in Safari).
  const region = list.querySelector('[role="region"]')
  if (!region || !list.offsetWidth) return
  const scale = box.width / list.offsetWidth / matrix.a
  for (const dot of region.querySelectorAll("[data-guest-status]")) {
    const rect = dot.getBoundingClientRect()
    const circle = document.createElementNS(plan.namespaceURI!, "circle")
    circle.setAttribute("cx", String((rect.left + rect.width / 2 - box.left) / matrix.a))
    circle.setAttribute("cy", String((rect.top + rect.height / 2 - box.top) / matrix.a))
    circle.setAttribute("r", String(rect.width / 2 / matrix.a))
    circle.setAttribute("fill", getComputedStyle(dot).backgroundColor)
    panel.append(circle)
  }
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent?.trim()
    const parent = node.parentElement
    if (!value || !parent || parent.closest(".sr-only, svg")) continue
    range.selectNodeContents(node)
    const rect = range.getBoundingClientRect()
    const bounds = (parent.closest(".truncate") ?? parent).getBoundingClientRect()
    const right = Math.min(rect.right, bounds.right, box.right)
    if (rect.bottom <= box.top || rect.top >= box.bottom || right <= rect.left) continue
    const style = getComputedStyle(parent)
    const text = document.createElementNS(plan.namespaceURI!, "text")
    text.setAttribute("x", String((rect.left - box.left) / matrix.a))
    text.setAttribute("y", String((rect.top + rect.height / 2 - box.top) / matrix.a))
    text.setAttribute("dominant-baseline", "central")
    text.setAttribute("font-size", String(parseFloat(style.fontSize) * scale))
    text.setAttribute("font-weight", style.fontWeight)
    text.setAttribute("fill", style.color)
    if (parent.closest(".truncate")) {
      text.setAttribute("textLength", String((right - rect.left) / matrix.a))
      text.setAttribute("lengthAdjust", "spacingAndGlyphs")
    }
    text.textContent =
      right < rect.right - 1
        ? value.slice(0, Math.max(0, Math.floor((value.length * (right - rect.left)) / rect.width) - 1)) + "…"
        : value
    panel.append(text)
  }
}

async function embedImage(image: SVGImageElement) {
  if (image.href.baseVal.startsWith("data:")) return
  const response = await fetch(image.href.baseVal, { mode: "same-origin" })
  if (!response.ok) throw new Error("Missing map icon")
  const reader = new FileReader()
  const ready = new Promise<void>((resolve, reject) => {
    reader.onload = () => {
      image.setAttribute("href", String(reader.result))
      resolve()
    }
    reader.onerror = reject
  })
  reader.readAsDataURL(await response.blob())
  await ready
}

export async function floorPng(plan: SVGSVGElement): Promise<Blob> {
  const [x, y, w, h] = plan.dataset.planBounds!.split(" ").map(Number)
  const copy = plan.cloneNode(true) as SVGSVGElement
  const group = plan.querySelector<SVGGElement>(":scope > g")!
  const scene = copy.querySelector<SVGGElement>(":scope > g")!
  scene.removeAttribute("transform")
  scene.removeAttribute("style")
  copy.querySelectorAll("foreignObject, .focus-ring").forEach((el) => el.remove())
  const style = getComputedStyle(plan)
  for (const key of style) {
    if (key.startsWith("--")) copy.style.setProperty(key, style.getPropertyValue(key))
  }
  copy.style.fontFamily = style.fontFamily
  copy.style.color = style.color
  addBarGuests(plan, group, copy)
  const pad = 5
  const width = w + pad * 2
  const height = h + pad * 2
  const scale = Math.min(4, 2800 / Math.max(width, height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  copy.setAttribute("viewBox", [x - pad, y - pad, width, height].join(" "))
  copy.setAttribute("width", String(canvas.width))
  copy.setAttribute("height", String(canvas.height))
  const ctx = canvas.getContext("2d")!
  ctx.fillStyle = getComputedStyle(plan.parentElement!).backgroundColor
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await Promise.all(Array.from(copy.querySelectorAll("image"), embedImage))
  const img = new Image()
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(copy))
  await img.decode()
  ctx.drawImage(img, 0, 0)
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed"))), "image/png")
  })
}
