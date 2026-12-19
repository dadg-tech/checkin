package receipts

// OCRSlots samples how many Tesseract permits are held. Time spent waiting
// for the document budget counts as busy. QR decoding has its own queue.
func OCRSlots(recognizer Recognizer) (busy, capacity int) {
	if scanner, ok := recognizer.(*Scanner); ok && scanner != nil {
		recognizer = scanner.ocr
	}
	if t, ok := recognizer.(*Tesseract); ok && t != nil {
		return t.gate.Slots()
	}
	return 0, 0
}
