// No block build step. WordPress supplies the editor dependencies.
(() => {
  const { createElement: h } = wp.element;
  const { useBlockProps } = wp.blockEditor;
  const { TextControl, SelectControl } = wp.components;

  for (const [name, title] of Object.entries({
    hero: "Hero",
    note: "Field note",
    aside: "Margin note",
  })) {
    wp.blocks.registerBlockType("field/" + name, {
      apiVersion: 3,
      title,
      category: "design",
      icon: name === "hero" ? "cover-image" : "edit",
      attributes: {
        text: { type: "string", default: "" },
        className: { type: "string", default: "" },
      },
      edit({ attributes, setAttributes }) {
        return h(
          "div",
          useBlockProps(),
          h(TextControl, {
            label: title,
            value: attributes.text,
            onChange: (text) => setAttributes({ text }),
          }),
          name === "hero" &&
            h(SelectControl, {
              label: "Desktop spacing",
              value: attributes.className,
              options: [
                { label: "Compact", value: "" },
                { label: "Open", value: "lg:py-24" },
              ],
              onChange: (className) => setAttributes({ className }),
            }),
        );
      },
      save: () => null,
    });
  }
})();
