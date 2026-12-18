// Generated from genui-catalog.json: the component vocabulary render_spec validates against and read_me
// describes. Keep this file in step with the JSON (a test compares them).
export const GENUI_CATALOG = {
  components: {
    Header: {
      description: "A section heading. Renders as a bold title.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          text: {
            description: "The heading text or number.",
            type: ["string", "number"],
          },
          size: {
            description: "Heading size; defaults to `lg`.",
            type: "string",
            enum: ["sm", "md", "lg", "xl", "2xl", "3xl"],
          },
        },
        required: ["text"],
      },
      slots: ["default"],
    },
    Text: {
      description: "A run of text. Use for paragraphs, labels, or inline copy.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          value: {
            description: "The text or number to display.",
            type: ["string", "number"],
          },
          size: {
            description: "Text size; defaults to `md`.",
            type: "string",
            enum: ["sm", "md", "lg", "xl", "2xl", "3xl"],
          },
          weight: {
            description: "Font weight.",
            type: "string",
            enum: ["normal", "medium", "semibold", "bold"],
          },
          color: {
            description: "Foreground color token.",
            type: "string",
            enum: ["emphasis", "secondary", "alpha-70", "white", "white-70", "white-50"],
          },
        },
        required: ["value"],
      },
      slots: ["default"],
    },
    Caption: {
      description: "Secondary, de-emphasized text under a primary element.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          value: {
            description: "The caption text or number.",
            type: ["string", "number"],
          },
        },
        required: ["value"],
      },
      slots: ["default"],
    },
    Divider: {
      description: "A horizontal rule between sections.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          flush: {
            description: "Whether the divider spans the full width with no inset.",
            type: "boolean",
          },
        },
      },
    },
    Diagram: {
      description:
        "A flowchart drawn from Mermaid source (`flowchart` or `graph`, with `TD`, `LR`, `BT` or `RL`), such as the steps of a process or a decision with its outcomes. Other Mermaid diagram types are shown as source text, so use a flowchart. Keep it small and label the steps in plain words.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          code: {
            type: "string",
            description:
              "Mermaid source, such as `flowchart LR` followed by `A[Order] --> B[Ship]`.",
          },
          title: {
            description: "A caption for the diagram, as text or a number.",
            type: ["string", "number"],
          },
        },
        required: ["code"],
      },
    },
    Fact: {
      description:
        "A label/value pair, rendered as a key followed by its value. Use for compact metadata, and put an answer's key figures side by side in a `Row`.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          label: {
            description: "The fact label (key) as text or a number.",
            type: ["string", "number"],
          },
          value: {
            description: "The fact value as text or a number.",
            type: ["string", "number"],
          },
          delta: {
            description: "Change from before.",
            type: "string",
          },
          trend: {
            description: "Change direction.",
            type: "string",
            enum: ["up", "down", "flat"],
          },
          upIsGood: {
            description: "Whether up is good.",
            type: "boolean",
          },
        },
        required: ["label", "value"],
      },
      slots: ["default"],
    },
    Button: {
      description:
        "A clickable button. Emits `press` on click. Set `submit` to submit an ancestor Form or Card instead.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          label: {
            description: "Button label text or number.",
            type: ["string", "number"],
          },
          buttonStyle: {
            description: "Visual style.",
            type: "string",
            enum: ["primary", "secondary", "outline", "ghost", "danger"],
          },
          block: {
            description: "Whether the button spans the full width.",
            type: "boolean",
          },
          submit: {
            description:
              "Render as a submit button for an ancestor Form/Card instead of a click button.",
            type: "boolean",
          },
          undoable: {
            description:
              "Delay the action with an undo control, for sends and other hard-to-reverse actions.",
            type: "boolean",
          },
        },
        required: ["label"],
      },
      slots: ["default"],
      events: ["press"],
    },
    Select: {
      description: "A dropdown selector. Emits `change` with the selected value.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          options: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: {
                  type: "string",
                },
                value: {
                  type: "string",
                },
              },
              required: ["label", "value"],
            },
            description: "Selectable options.",
          },
          placeholder: {
            description: "Placeholder text or number shown when nothing is selected.",
            type: ["string", "number"],
          },
          label: {
            description: "Accessible label for the control.",
            type: "string",
          },
          name: {
            description: "Field name used inside a Form.",
            type: "string",
          },
          defaultValue: {
            description: "Initially selected value.",
            type: "string",
          },
          required: {
            description: "Require a selection in a form.",
            type: "boolean",
          },
        },
        required: ["options"],
      },
      slots: ["default"],
      events: ["change"],
    },
    Input: {
      description:
        "A text input. Outside a Form it emits `submit` with its text on Enter (Ctrl or Cmd+Enter when `multiline`); inside a Form its value arrives with the Form's `submit`.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          inputType: {
            description: "Single-line input type. Values remain strings.",
            type: "string",
            enum: ["text", "password", "number"],
          },
          placeholder: {
            description: "Placeholder text.",
            type: "string",
          },
          multiline: {
            description:
              'Render a textarea instead of a single-line input; ignored when `inputType` is `"password"` or `"number"`.',
            type: "boolean",
          },
          label: {
            description: "Accessible label for the control.",
            type: "string",
          },
          name: {
            description: "Field name used inside a Form.",
            type: "string",
          },
          defaultValue: {
            description: "Initial text.",
            type: "string",
          },
          required: {
            description: "Require a value in a form.",
            type: "boolean",
          },
          minLength: {
            description: "Minimum text length.",
            type: "integer",
            minimum: 0,
            maximum: 9007199254740991,
          },
          maxLength: {
            description: "Maximum text length.",
            type: "integer",
            minimum: 0,
            maximum: 9007199254740991,
          },
          min: {
            description: "Minimum numeric value for a number input.",
            type: "number",
          },
          max: {
            description: "Maximum numeric value for a number input.",
            type: "number",
          },
        },
      },
      events: ["submit"],
    },
    DatePicker: {
      description:
        "A date, datetime, or time input. Emits `change` once per committed value: a pick from the picker, or a typed value on blur or Enter.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          inputType: {
            description: 'Temporal input type. Defaults to "date". Values remain strings.',
            type: "string",
            enum: ["date", "datetime", "time"],
          },
          value: {
            description:
              "Initial value: YYYY-MM-DD for date, HH:mm or HH:mm:ss with optional fraction of at most 9 digits for time, YYYY-MM-DDTHH:mm with optional :ss and fraction of at most 9 digits for datetime. A datetime with Z or ±HH:mm is an instant, displayed in the viewer's time zone and submitted with the same offset and precision. A datetime without an offset is local and submitted unchanged. An empty datetime submits with the viewer's offset and seconds.",
            type: "string",
          },
          min: {
            description:
              "Minimum value: YYYY-MM-DD for date, HH:mm or HH:mm:ss with optional fraction of at most 9 digits for time, YYYY-MM-DDTHH:mm with optional :ss and fraction of at most 9 digits for datetime. Datetimes with Z or ±HH:mm are converted to the viewer's time zone.",
            type: "string",
          },
          max: {
            description:
              "Maximum value: YYYY-MM-DD for date, HH:mm or HH:mm:ss with optional fraction of at most 9 digits for time, YYYY-MM-DDTHH:mm with optional :ss and fraction of at most 9 digits for datetime. Datetimes with Z or ±HH:mm are converted to the viewer's time zone.",
            type: "string",
          },
          label: {
            description: "Accessible label for the control.",
            type: "string",
          },
          name: {
            description: "Field name used inside a Form.",
            type: "string",
          },
          required: {
            description: "Require a date or time in a form.",
            type: "boolean",
          },
        },
      },
      events: ["change"],
    },
    Checkbox: {
      description: "A checkbox with a label. Emits `change` with whether it is checked.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          label: {
            description: "Label text or number next to the checkbox.",
            type: ["string", "number"],
          },
          name: {
            description: "Field name used inside a Form.",
            type: "string",
          },
          required: {
            description: "Require the checkbox to be checked.",
            type: "boolean",
          },
          defaultChecked: {
            description: "Whether the checkbox starts checked.",
            type: "boolean",
          },
          variant: {
            description: "Whether to render a checkbox or switch.",
            type: "string",
            enum: ["checkbox", "switch"],
          },
        },
        required: ["label"],
      },
      events: ["change"],
    },
    Slider: {
      description:
        "A numeric range control. Emits `change` with the value once an adjustment finishes.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          name: {
            description: "Field name used inside a Form.",
            type: "string",
          },
          label: {
            description: "Accessible label for the control.",
            type: "string",
          },
          min: {
            type: "number",
            description: "Minimum value.",
          },
          max: {
            type: "number",
            description: "Maximum value.",
          },
          step: {
            description: "Value increment. Defaults to 1.",
            type: "number",
          },
          defaultValue: {
            description: "Initial value.",
            type: "number",
          },
          unit: {
            description: "Unit shown with the value.",
            type: "string",
          },
        },
        required: ["min", "max"],
      },
      events: ["change"],
    },
    RadioGroup: {
      description:
        "A group of mutually exclusive radio options. Emits `change` with the selected value.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          options: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: {
                  type: "string",
                },
                value: {
                  type: "string",
                },
                description: {
                  type: "string",
                },
              },
              required: ["label", "value"],
            },
            description: "Selectable options.",
          },
          name: {
            description: "Field name used inside a Form.",
            type: "string",
          },
          label: {
            description: "Accessible name for the group.",
            type: "string",
          },
          defaultValue: {
            description: "Initially selected value.",
            type: "string",
          },
          required: {
            description: "Require a selected option in a form.",
            type: "boolean",
          },
        },
        required: ["options"],
      },
      slots: ["default"],
      events: ["change"],
    },
    CheckboxGroup: {
      description:
        "A group of checkbox options where any number can be checked. Set `progress` for a checklist the user works through. Emits `change` with the checked values.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          options: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: {
                  type: "string",
                },
                value: {
                  type: "string",
                },
                description: {
                  type: "string",
                },
              },
              required: ["label", "value"],
            },
            description: "Selectable options.",
          },
          name: {
            description: "Field name used inside a Form.",
            type: "string",
          },
          label: {
            description: "Accessible name for the group.",
            type: "string",
          },
          defaultValue: {
            description: "Initially checked values.",
            type: "array",
            items: {
              type: "string",
            },
          },
          progress: {
            description: "Show how many options are checked, with a progress bar.",
            type: "boolean",
          },
          required: {
            description: "Require at least one checked option in a form.",
            type: "boolean",
          },
        },
        required: ["options"],
      },
      slots: ["default"],
      events: ["change"],
    },
    Form: {
      description:
        "Wraps named child controls (Select, Input, Checkbox, RadioGroup, CheckboxGroup, or DatePicker with a `name`). Emits `submit` with every named control's value, keyed by `name`.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          gap: {
            description: "Gap between children in 4px units. 0 to 8 is the supported range.",
            type: "number",
            minimum: 0,
            maximum: 8,
          },
        },
      },
      slots: ["default"],
      events: ["submit"],
    },
    Card: {
      description:
        "A module the reader scans or acts on, such as a summary, a checklist, a form, or one option in a comparison. It renders as a panel, so keep plain sections (a `Header` with `Text` or `Markdown`) outside cards, and do not wrap the whole answer in one card or nest cards. It takes on a framed surface when `background` is set, when `confirm`/`cancel` add a footer, or when it is a slot in a `Carousel`. Set `asForm` to collect named child control values on submit.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          title: {
            description: "Optional card title text or number.",
            type: ["string", "number"],
          },
          padding: {
            description: "Padding in 4px units (e.g. 2 = 8px). 0 to 8 is the supported range.",
            type: "number",
            minimum: 0,
            maximum: 8,
          },
          background: {
            description:
              "Background color or gradient. Resource-loading functions and CSS escapes are ignored. Setting this also switches the card's own text to white, since a custom background makes the card a tinted surface; children can still opt into a different color explicitly.",
            type: "string",
          },
          asForm: {
            description:
              "Render as a form; submitting it, through the confirm button or a child Button with `submit`, emits `confirm` with every named child control's value, keyed by `name`.",
            type: "boolean",
          },
          confirm: {
            description: "Confirm button shown in the footer; emits `confirm`.",
            type: "object",
            properties: {
              label: {
                description: "Footer button label text or number.",
                type: ["string", "number"],
              },
            },
            required: ["label"],
          },
          cancel: {
            description: "Cancel button shown in the footer; emits `cancel`.",
            type: "object",
            properties: {
              label: {
                description: "Footer button label text or number.",
                type: ["string", "number"],
              },
            },
            required: ["label"],
          },
        },
      },
      slots: ["default"],
      events: ["confirm", "cancel"],
    },
    Col: {
      description: "A vertical stack; children laid out top to bottom.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          gap: {
            description: "Gap between children in 4px units. 0 to 8 is the supported range.",
            type: "number",
            minimum: 0,
            maximum: 8,
          },
          align: {
            description: "Cross-axis alignment.",
            type: "string",
            enum: ["start", "center", "end"],
          },
        },
      },
      slots: ["default"],
    },
    Row: {
      description: "A horizontal row; children laid out left to right.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          gap: {
            description: "Gap between children in 4px units. 0 to 8 is the supported range.",
            type: "number",
            minimum: 0,
            maximum: 8,
          },
          align: {
            description: "Cross-axis alignment.",
            type: "string",
            enum: ["start", "center", "end"],
          },
          justify: {
            description: "Main-axis distribution.",
            type: "string",
            enum: ["start", "center", "end", "between"],
          },
        },
      },
      slots: ["default"],
    },
    Spacer: {
      description: "Empty space that pushes neighbors apart.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {},
      },
    },
    Badge: {
      description: "A small labeled tag, e.g. for status or category.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          value: {
            description: "Badge text or number.",
            type: ["string", "number"],
          },
          variant: {
            description: "Visual variant token.",
            type: "string",
          },
        },
        required: ["value"],
      },
      slots: ["default"],
    },
    Box: {
      description:
        "A generic container for composition, e.g. a progress bar built from an outer track Box containing a partial-width fill Box. Size accepts numbers (pixels) and CSS lengths; background accepts colors and gradients. These render as inline styles rather than data-attribute hooks.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          width: {
            description:
              'Width; a number is pixels, a string is a CSS length such as "50%" or "12rem".',
            type: ["string", "number"],
          },
          height: {
            description: 'Height; a number is pixels, a string is a CSS length such as "1.5rem".',
            type: ["string", "number"],
          },
          radius: {
            description:
              'Corner radius in pixels, at most 12 (a larger number shows as 12); "full" shows as 8.',
            anyOf: [
              {
                type: "string",
                const: "full",
              },
              {
                type: "number",
              },
            ],
          },
          background: {
            description:
              "Background color or gradient. Resource-loading functions and CSS escapes are ignored.",
            type: "string",
          },
        },
      },
      slots: ["default"],
    },
    Tabs: {
      description:
        "Panels the user switches between with tabs, one visible at a time. Use it for parallel content the user looks at one part at a time, such as options, plans, or days. Each child is one panel, usually a Col, labeled by the matching entry in `tabs`.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          tabs: {
            type: "array",
            items: {
              type: ["string", "number"],
            },
            description: "Tab labels as text or numbers, one per child panel, in order.",
          },
          label: {
            description: "Accessible name as text or a number for the row of tabs.",
            type: ["string", "number"],
          },
        },
        required: ["tabs"],
      },
      slots: ["default"],
    },
    ListView: {
      description: "A vertical list container. Wrap `ListViewItem` children as rows.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {},
      },
      slots: ["default"],
    },
    ListViewItem: {
      description:
        "A row inside a ListView. Emits `press` when the row is clicked or activated with Enter or Space.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {},
      },
      slots: ["default"],
      events: ["press"],
    },
    Steps: {
      description:
        "Numbered steps to follow in order, such as instructions or a how-to guide. Each step has a short `title` saying what to do and an optional `detail` on how.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          steps: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: {
                  description: "What to do, in a few words, as text or a number.",
                  type: ["string", "number"],
                },
                detail: {
                  description: "How to do it, or what to watch for, as text or a number.",
                  type: ["string", "number"],
                },
              },
              required: ["title"],
            },
            description: "The steps, in order.",
          },
        },
        required: ["steps"],
      },
    },
    Timeline: {
      description:
        "Events in time order, each with a time or date label, such as a schedule, an itinerary, or a history.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                time: {
                  description:
                    "When it happens, as the user should read it, such as `Day 1`, `6:00 pm`, or `1969`, as text or a number.",
                  type: ["string", "number"],
                },
                title: {
                  description: "What happens, as text or a number.",
                  type: ["string", "number"],
                },
                detail: {
                  description: "More about it, as text or a number.",
                  type: ["string", "number"],
                },
              },
              required: ["time", "title"],
            },
            description: "The events, in time order.",
          },
        },
        required: ["items"],
      },
    },
    Table: {
      description:
        "Tabular data. Provide `columns` and `rows`; each row is an array of cells matching the columns.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          columns: {
            description: "Column definitions.",
            type: "array",
            items: {
              type: "object",
              properties: {
                label: {
                  type: "string",
                  description: "Column header label.",
                },
                align: {
                  description: "Cell alignment.",
                  type: "string",
                  enum: ["start", "end"],
                },
                format: {
                  description: "Cell value format.",
                  type: "object",
                  properties: {
                    kind: {
                      type: "string",
                      enum: ["number", "currency", "percent", "date"],
                      description:
                        "Format kind. `percent` takes a fraction, so 0.25 renders as 25%.",
                    },
                    currency: {
                      description: "Currency code.",
                      type: "string",
                    },
                    decimals: {
                      description: "Decimal places.",
                      type: "number",
                    },
                  },
                  required: ["kind"],
                },
              },
              required: ["label"],
            },
          },
          rows: {
            description: "Rows of cells.",
            type: "array",
            items: {
              type: "array",
              items: {
                description: "A cell value.",
                type: ["string", "number", "boolean"],
              },
            },
          },
          sortable: {
            description: "Allow header sorting.",
            type: "boolean",
          },
        },
      },
      slots: ["default"],
    },
    Markdown: {
      description: "A markdown string, rendered with GitHub-flavored markdown.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          value: {
            type: "string",
            description: "Markdown source.",
          },
        },
        required: ["value"],
      },
      slots: ["default"],
    },
    Chart: {
      description:
        "A chart. `variant` selects bar, hbar (bars across, one per label: a ranking, or a budget by category), line, pie, sparkline, area, scatter (each point at its `x` and `value`; without `x`, at its position) or radar (one axis per labelled point, three or more; series are polygons) rendering. Provide `data` for a single series, or `series` for multiple named series (`series` takes precedence over `data` when both are present). Set `stacked` to accumulate series values instead of overlaying them, and `showAxis`/`showLegend` to add y-axis ticks, x-axis point labels, and a legend. hbar and scatter always show their axes.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          variant: {
            type: "string",
            enum: ["bar", "line", "pie", "sparkline", "area", "hbar", "scatter", "radar"],
            description: "Chart variant.",
          },
          data: {
            description: "Data points for a single series.",
            type: "array",
            items: {
              type: "object",
              properties: {
                label: {
                  description: "Point label.",
                  type: "string",
                },
                value: {
                  type: "number",
                  description: "Point value.",
                },
                x: {
                  description:
                    "Horizontal position (scatter variant only; the point's position without one).",
                  type: "number",
                },
              },
              required: ["value"],
            },
          },
          series: {
            description: "Multiple named series; takes precedence over `data` when present.",
            type: "array",
            items: {
              type: "object",
              properties: {
                label: {
                  description: "Series label, shown in the legend.",
                  type: "string",
                },
                color: {
                  description:
                    "Series color. One of `emphasis`, `secondary`, `alpha-70`, `white`, `white-70`, or `white-50`, matching Text's `color` tokens; other values have no visual effect.",
                  type: "string",
                },
                data: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      label: {
                        description: "Point label.",
                        type: "string",
                      },
                      value: {
                        type: "number",
                        description: "Point value.",
                      },
                      x: {
                        description:
                          "Horizontal position (scatter variant only; the point's position without one).",
                        type: "number",
                      },
                    },
                    required: ["value"],
                  },
                  description: "Data points for this series.",
                },
              },
              required: ["data"],
            },
          },
          stacked: {
            description:
              "Accumulate series values instead of overlaying them (bar and area variants; ignored for line and sparkline).",
            type: "boolean",
          },
          showAxis: {
            description: "Show y-axis ticks and x-axis point labels.",
            type: "boolean",
          },
          showLegend: {
            description: "Show a legend mapping each series to its color.",
            type: "boolean",
          },
          color: {
            description:
              "Series color (single-series mode only). One of `emphasis`, `secondary`, `alpha-70`, `white`, `white-70`, or `white-50`, matching Text's `color` tokens; other values have no visual effect.",
            type: "string",
          },
        },
        required: ["variant"],
      },
    },
    Progress: {
      description:
        'A horizontal progress bar: how far along a goal, a budget used or a task is. `value` counts against `max` (100 by default). It writes the percentage at the end unless `valueLabel` says something else, such as "$420 of $600".',
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          value: {
            description: "How far along, from 0 to `max`.",
            type: "number",
          },
          max: {
            description: "The value that counts as complete. Defaults to 100.",
            type: "number",
          },
          label: {
            description: "What the bar measures.",
            type: "string",
          },
          valueLabel: {
            description: "Text at the end in place of the percentage.",
            type: "string",
          },
          tone: {
            description: "Colour: `default`, `success`, `warning` or `danger`.",
            type: "string",
            enum: ["default", "success", "warning", "danger"],
          },
        },
        required: ["value"],
      },
    },
    Gauge: {
      description:
        "A half-circle dial: one value within a range, such as a score, a charge or a limit. It writes the value in the middle unless `valueLabel` says something else.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          value: {
            description: "The value on the dial.",
            type: "number",
          },
          min: {
            description: "The lowest value on the dial. Defaults to 0.",
            type: "number",
          },
          max: {
            description: "The highest value on the dial. Defaults to 100.",
            type: "number",
          },
          label: {
            description: "What the dial measures, under it.",
            type: "string",
          },
          valueLabel: {
            description: "Text in the middle in place of the number.",
            type: "string",
          },
          tone: {
            description: "Colour: `default`, `success`, `warning` or `danger`.",
            type: "string",
            enum: ["default", "success", "warning", "danger"],
          },
        },
        required: ["value"],
      },
    },
    Stat: {
      description:
        "A big-number tile for one key figure: label, value and change, with an optional trend line and progress bar under them. Put several side by side in a `Row` for a dashboard strip. Use `Fact` for small label/value pairs.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          label: {
            description: "What the figure is.",
            type: ["string", "number"],
          },
          value: {
            description: "The figure, as text or a number.",
            type: ["string", "number"],
          },
          delta: {
            description: 'Change from before, such as "+4%".',
            type: "string",
          },
          trend: {
            description: "Change direction.",
            type: "string",
            enum: ["up", "down", "flat"],
          },
          upIsGood: {
            description:
              "Whether up is good (the change is green when it goes that way). Defaults to true.",
            type: "boolean",
          },
          caption: {
            description: 'A line under the figure, such as "vs last week".',
            type: "string",
          },
          spark: {
            description:
              "Recent values, drawn as a small trend line under the figure (two or more).",
            type: "array",
            items: {
              type: "number",
            },
          },
          progress: {
            description: "A progress bar under the figure, from 0 to 100.",
            type: "number",
          },
        },
        required: ["label", "value"],
      },
    },
    Citation: {
      description:
        "A source the answer draws on, shown as a card with its title and site that links to it. Use one per source.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          title: {
            description: "The source's title as text or a number.",
            type: ["string", "number"],
          },
          url: {
            description: "Link to the source; only http and https links open.",
            type: "string",
          },
          source: {
            description:
              "Where it comes from, such as a site or publication, as text or a number. Defaults to the link's domain.",
            type: ["string", "number"],
          },
          snippet: {
            description: "A short quote or summary of what the source says, as text or a number.",
            type: ["string", "number"],
          },
        },
        required: ["title"],
      },
    },
    Alert: {
      description: "A highlighted message conveying urgency. `tone` drives the severity.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          title: {
            description: "Alert title text or number.",
            type: ["string", "number"],
          },
          description: {
            description: "Supporting description text or number.",
            type: ["string", "number"],
          },
          tone: {
            description: "Severity tone; defaults to `info`.",
            type: "string",
            enum: ["info", "success", "warning", "danger"],
          },
        },
      },
      slots: ["default"],
    },
    Carousel: {
      description:
        "A horizontally scrollable group of `Card` children (max 10). Set `label` for an accessible name.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          label: {
            description: "Accessible label for the carousel.",
            type: "string",
          },
        },
      },
      slots: ["default"],
    },
    Icon: {
      description:
        "A small line icon from the built-in set. `size` controls the rendered pixel size.",
      props: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          name: {
            type: "string",
            enum: [
              "sun",
              "moon",
              "cloud",
              "rain",
              "snow",
              "wind",
              "play",
              "pause",
              "check",
              "x",
              "star",
              "heart",
              "arrow-right",
              "arrow-up-right",
              "chevron-right",
              "calendar",
              "clock",
              "map-pin",
              "plane",
              "truck",
              "credit-card",
              "user",
              "search",
              "bell",
            ],
            description: "Which built-in icon to render.",
          },
          size: {
            description: "Icon size; defaults to `md` (16px).",
            type: "string",
            enum: ["sm", "md", "lg"],
          },
        },
        required: ["name"],
      },
    },
  },
} as const;
