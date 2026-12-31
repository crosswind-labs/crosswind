const buttonStates = {
  ready: "bg-blue-600 text-white hover:bg-blue-700",
  disabled: "opacity-50 cursor-not-allowed border border-ink",
};

export function Button(disabled = false) {
  const classes = buttonStates[disabled ? "disabled" : "ready"];
  return '<button type="button" class="py-2 px-4 rounded-full text-sm font-medium ' +
    classes + '" ' + (disabled ? 'disabled>Sold out' : 'popovertarget="excerpt">Read issue') + '</button>';
}

export function UnusedDialog() {
  return '<dialog class="backdrop:blur-3xl">Subscribe</dialog>';
}
