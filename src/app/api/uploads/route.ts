import { NextResponse } from "next/server";
import { saveUploadedImage, UploadValidationError } from "@/lib/storage";

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing 'file' field in multipart form data." },
        { status: 400 }
      );
    }

    const saved = await saveUploadedImage(file);
    return NextResponse.json(saved, { status: 201 });
  } catch (error) {
    if (error instanceof UploadValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Upload failed:", error);
    return NextResponse.json(
      { error: "Failed to save uploaded image." },
      { status: 500 }
    );
  }
}
