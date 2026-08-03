import { NextResponse } from "next/server";
import { getCompressStats, flushAggregate } from "@/lib/headroom/compressStats";

export const dynamic = "force-dynamic";

// App-side headroom compression stats (recorded from /v1/compress results,
// which headroom's own dashboard never persists). See compressStats.js.
export async function GET() {
  try {
    flushAggregate();
    return NextResponse.json(getCompressStats());
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
