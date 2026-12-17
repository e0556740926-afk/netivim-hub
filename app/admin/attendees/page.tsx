"use client"
import { Suspense } from "react"
import AttendeesWorkspace from "@/components/attendees/AttendeesWorkspace"

export default function AttendeesPage() {
  return <Suspense fallback={null}><AttendeesWorkspace base="/admin" /></Suspense>
}
