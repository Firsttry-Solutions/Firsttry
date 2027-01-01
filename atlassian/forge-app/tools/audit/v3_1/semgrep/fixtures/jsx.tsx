declare const user: string;
// ruleid: ft-dangerously-set-innerhtml
const v = <div dangerouslySetInnerHTML={{__html: user}} />;
// ok: ft-dangerously-set-innerhtml
const w = <div className="x" />;
