import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Renders Markdown (tables, lists, headings, emphasis). Raw HTML in the text is shown as text, never executed. */
export function Rich({ text, className }: { text: string; className?: string }) {
  return (
    <div className={"rich" + (className ? " " + className : "")}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
          img: ({ alt }) => <span>{alt}</span>,
          table: ({ children }) => <div className="table-wrap"><table>{children}</table></div>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
