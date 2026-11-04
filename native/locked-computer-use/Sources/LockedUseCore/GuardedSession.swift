import Foundation

@MainActor
public protocol GuardedSystem: AnyObject {
  var locked: Bool { get }
  var stateKnown: Bool { get }
  func cover() throws
  func unlock(turn: String) throws
  func lock()
  func uncover() throws
}

public extension GuardedSystem { var stateKnown: Bool { true } }

/// The cover is released only after the OS reports a real lock, never on a timer.
@MainActor
public final class GuardedSession {
  public enum Interruption { case physicalInput, guardianLost, hostLost, displayChanged }
  private let system: any GuardedSystem
  private var turn: String?
  private var expires: TimeInterval = 0
  private var covered = false
  private var relocking = false
  private var suppressed = false
  private var finishingRelock = false
  private var unlocking = false
  public var isGuarding: Bool { covered }
  public var onAccessRevoked: (() -> Void)?
  public init(system: any GuardedSystem) { self.system = system }

  public func begin(turn: String, now: TimeInterval) throws {
    guard system.stateKnown, !suppressed, !relocking, self.turn == nil, !turn.isEmpty, now.isFinite else {
      throw LockedUseError.unavailable("Unlock your Mac manually before continuing Computer Use.")
    }
    guard system.locked else { return }
    do {
      covered = true
      try system.cover()
      self.turn = turn
      expires = now + 30
      unlocking = true
      do { try system.unlock(turn: turn) }
      catch { unlocking = false; throw error }
      unlocking = false
      guard !system.locked, self.turn == turn, !suppressed, covered else { throw LockedUseError.unavailable("The guarded unlock was interrupted.") }
    } catch {
      end()
      throw error
    }
  }

  public func canOperate(turn: String, now: TimeInterval) -> Bool {
    system.stateKnown && self.turn == turn && !suppressed && !relocking && covered && now < expires && !system.locked
  }

  public func end() {
    turn = nil
    guard covered else { return }
    relocking = true
    finishRelock()
  }

  public func interrupt(_ reason: Interruption) {
    suppressed = true
    end()
  }

  public func check(now: TimeInterval) {
    if relocking { finishRelock(); return }
    if unlocking {
      if !system.stateKnown || now >= expires { onAccessRevoked?(); end() }
      return
    }
    if turn != nil && (!system.stateKnown || now >= expires || system.locked) { onAccessRevoked?(); end(); return }
    if system.stateKnown && !covered && !system.locked { suppressed = false }
  }

  private func finishRelock() {
    guard !finishingRelock else { return }
    finishingRelock = true
    defer { finishingRelock = false }
    if !system.stateKnown || !system.locked { system.lock() }
    guard !unlocking else { return }
    guard system.stateKnown, system.locked else { return }
    do { try system.uncover() } catch { return }
    covered = false
    relocking = false
  }
}
