module session {
  var score: int
  action init = score' = 0
  action step = score' = score + 1
  val finishedRunCounts = score >= 0
}
