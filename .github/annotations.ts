/**
 * A test reporter for GitHub Actions: each failed test becomes an error
 * annotation, which the public checks API shows, while a job's log needs
 * the repository's admin rights.
 */
import { Transform } from "node:stream";
import { inspect } from "node:util";

/** One event from the test runner, as far as this reporter reads it. */
type TestEvent = {
  readonly type: string;
  readonly data: {
    readonly name: string;
    readonly details?: {
      readonly error?: Error & { readonly failureType?: string };
    };
  };
};

// GitHub reads %, CR and LF in a workflow command as escapes, and a comma or colon ends a property.
const escaped = (text: string) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const property = (text: string) =>
  escaped(text).replaceAll(",", "%2C").replaceAll(":", "%3A");

const annotationOf = ({ type, data }: TestEvent): string => {
  const error = data.details?.error;
  return type === "test:fail" &&
    error !== undefined &&
    error.failureType !== "subtestsFailed"
    ? `::error title=${property(data.name)}::${escaped(inspect(error.cause ?? error).slice(0, 4000))}\n`
    : "";
};

export default new Transform({
  writableObjectMode: true,
  transform(event: TestEvent, _encoding, done) {
    done(null, annotationOf(event));
  },
});
