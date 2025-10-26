import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, doc, setDoc, onSnapshot, collection, query, where, getDocs, orderBy, limit } from 'firebase/firestore';
import { Calendar, CheckCircle, XCircle, AlertTriangle, MessageSquare, Loader, Clock } from 'lucide-react';

// --- FIREBASE GLOBAL VARIABLES ---
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-app-id';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {};
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;

// Initialize Firebase (outside component for singleton instance)
let app;
let db;
let auth;

try {
  if (Object.keys(firebaseConfig).length > 0) {
    app = initializeApp(firebaseConfig);
    db = getFirestore(app);
    auth = getAuth(app);
  } else {
    console.error("Firebase config is missing.");
  }
} catch (error) {
  console.error("Firebase initialization failed:", error);
}

// --- CONSTANTS ---
const LOG_COLLECTION = `artifacts/${appId}/users`;
const BOWEL_LOG_PATH = (userId) => `${LOG_COLLECTION}/${userId}/bowel_log`;
const REMINDER_SCHEDULE = [9, 17, 23]; // Fixed reminders at 9 AM, 5 PM, 11 PM (24-hour format)
const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;
const TODAY_KEY = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

// --- UTILITY FUNCTIONS ---

/**
 * Calculates the next scheduled reminder time based on the fixed schedule.
 * @param {string} lastLogDate - YYYY-MM-DD of the last known bowel movement.
 * @param {number} lastInteractionTime - Unix timestamp of the last time the user interacted with the prompt.
 * @returns {number} Unix timestamp for the next prompt.
 */
const getNextReminderTime = (lastLogDate, lastInteractionTime) => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const tomorrow = new Date(now.setDate(now.getDate() + 1)).toISOString().slice(0, 10);

    // If already logged today, next reminder is 9 AM tomorrow.
    if (lastLogDate === today) {
        const nextDay = new Date(tomorrow);
        nextDay.setHours(REMINDER_SCHEDULE[0], 0, 0, 0);
        return nextDay.getTime();
    }

    // If the user pressed 'No' and set an 8-hour delay
    if (lastInteractionTime) {
        const customDelayTime = lastInteractionTime + EIGHT_HOURS_MS;
        if (customDelayTime > now.getTime()) {
            return customDelayTime;
        }
    }

    // Check fixed schedule
    for (const hour of REMINDER_SCHEDULE) {
        const reminderTime = new Date();
        reminderTime.setHours(hour, 0, 0, 0);

        // If the scheduled time is in the future, that's the next reminder.
        if (reminderTime.getTime() > now.getTime()) {
            // Ensure this time is also after any custom 8-hour delay that might have expired
            if (!lastInteractionTime || reminderTime.getTime() > lastInteractionTime + EIGHT_HOURS_MS) {
                 return reminderTime.getTime();
            }
        }
    }

    // If all fixed times for today have passed, set next reminder to 9 AM tomorrow.
    const nextDay = new Date(tomorrow);
    nextDay.setHours(REMINDER_SCHEDULE[0], 0, 0, 0);
    return nextDay.getTime();
};

// --- NOTIFICATION HANDLERS (New/Modified) ---

/**
 * Requests notification permission from the user.
 * This is the step that allows notifications when deployed.
 */
const requestNotificationPermission = () => {
    if (!("Notification" in window)) {
        console.warn("This browser does not support desktop notification.");
        return;
    }

    if (Notification.permission !== "granted" && Notification.permission !== "denied") {
        Notification.requestPermission().then(permission => {
            console.log("Notification permission status:", permission);
        });
    }
};

/**
 * Sends a standard Web Notification if permission is granted.
 */
const sendNotification = () => {
    if (Notification.permission === "granted") {
        new Notification("💩 Did you poop today?", {
            body: "Your daily check-in is ready! Tap to log your status.",
            icon: "https://placehold.co/64x64/3B82F6/ffffff?text=💩",
            tag: 'bowel-check-in', // Prevents flooding with identical notifications
            renotify: true
        });
    }
};


// --- REACT COMPONENTS ---

// Prompt Card Component
const PromptCard = ({ status, nextReminderTime, onYes, onNo }) => {
    const [currentTime, setCurrentTime] = useState(Date.now());

    useEffect(() => {
        const timer = setInterval(() => {
            setCurrentTime(Date.now());
        }, 1000);
        return () => clearInterval(timer);
    }, []);

    const timeUntilReminder = nextReminderTime - currentTime;
    const hours = Math.floor(timeUntilReminder / (60 * 60 * 1000));
    const minutes = Math.floor((timeUntilReminder % (60 * 60 * 1000)) / (60 * 1000));

    // Show a loading/scheduled state if the reminder is not due yet
    if (timeUntilReminder > 0) {
        return (
            <div className="bg-blue-50 border-2 border-blue-200 text-blue-700 p-6 rounded-xl shadow-lg w-full max-w-md mx-auto animate-pulse-slow">
                <Clock className="w-8 h-8 mx-auto mb-3" />
                <h3 className="text-xl font-semibold mb-2 text-center">Reminder Scheduled</h3>
                <p className="text-center font-bold">
                    Next check in: {hours}h {minutes}m
                </p>
                <p className="text-sm text-center mt-2 opacity-75">
                    *Notification will be triggered when due (if app is open or minimized).*
                </p>
            </div>
        );
    }

    // Show the actual prompt if overdue or exactly due
    return (
        <div className="bg-white border-4 border-indigo-500 p-8 rounded-2xl shadow-2xl w-full max-w-md mx-auto transform transition-all hover:scale-[1.02]">
            <h2 className="text-3xl font-extrabold text-indigo-700 text-center mb-6">
                <MessageSquare className="inline w-8 h-8 mr-2 text-indigo-500" /> Daily Check-in
            </h2>
            <p className="text-2xl font-bold text-gray-800 text-center mb-8">
                Did you poop today?
            </p>
            {/* Removed 'Missed' status text as it was redundant with the prompt */}
            <div className="flex justify-center space-x-4">
                <button
                    onClick={onYes}
                    className="flex items-center justify-center px-6 py-3 bg-green-500 text-white font-bold rounded-xl shadow-md hover:bg-green-600 transition duration-300 transform hover:scale-105"
                >
                    <CheckCircle className="w-5 h-5 mr-2" /> Yes!
                </button>
                <button
                    onClick={onNo}
                    className="flex items-center justify-center px-6 py-3 bg-red-500 text-white font-bold rounded-xl shadow-md hover:bg-red-600 transition duration-300 transform hover:scale-105"
                >
                    <XCircle className="w-5 h-5 mr-2" /> No
                </button>
            </div>
        </div>
    );
};

// Calendar Component
const LogCalendar = ({ logs, userId }) => {
    const today = TODAY_KEY;

    // Create an array of 30 days starting from today backwards
    const calendarDays = useMemo(() => {
        const days = [];
        let currentDate = new Date();
        currentDate.setHours(0, 0, 0, 0); // Start of today

        for (let i = 0; i < 30; i++) {
            const dateKey = currentDate.toISOString().slice(0, 10);
            const status = logs[dateKey] ? logs[dateKey].status : 'Pending';

            days.push({
                dateKey,
                dayOfMonth: currentDate.getDate(),
                status: status, // 'Yes', 'No', or 'Pending'
                isToday: dateKey === today,
            });

            currentDate.setDate(currentDate.getDate() - 1); // Move back one day
        }
        return days.reverse(); // Display oldest on the left
    }, [logs, today]);

    const getDayStyle = (day) => {
        if (day.status === 'Yes') return 'bg-green-500 text-white shadow-green-400/50';
        if (day.status === 'No') return 'bg-red-500 text-white shadow-red-400/50';
        if (day.isToday) return 'bg-yellow-300 text-gray-800 border-2 border-yellow-500 shadow-yellow-400/50';
        return 'bg-gray-100 text-gray-600 border border-gray-200';
    };

    return (
        <div className="p-6 bg-white rounded-xl shadow-lg border border-gray-100">
            <h3 className="text-xl font-semibold text-gray-800 mb-4 flex items-center">
                <Calendar className="w-5 h-5 mr-2 text-indigo-500" /> Last 30 Days Log
            </h3>
            <div className="grid grid-cols-7 gap-1 sm:grid-cols-10 md:grid-cols-15 md:gap-2">
                {calendarDays.map((day) => (
                    <div
                        key={day.dateKey}
                        className={`text-center p-1 sm:p-2 rounded-lg text-xs font-medium cursor-default transition duration-300 shadow-md ${getDayStyle(day)}`}
                        title={`${day.dateKey}: ${day.status}`}
                    >
                        {day.dayOfMonth}
                    </div>
                ))}
            </div>
            <p className="text-xs mt-4 text-gray-500">
                Logged in as User ID: <span className="font-mono text-gray-700 break-all">{userId}</span>
            </p>
        </div>
    );
};

// Alert Modal
const AlertModal = ({ isVisible, onClose }) => {
    if (!isVisible) return null;

    return (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
            <div className="bg-white p-8 rounded-xl shadow-2xl w-full max-w-lg transform scale-100 transition-all">
                <div className="text-center mb-6">
                    <AlertTriangle className="w-12 h-12 text-yellow-600 mx-auto mb-4" />
                    <h3 className="text-2xl font-extrabold text-red-600">ATTENTION: THREE DAY STREAK!</h3>
                </div>
                <p className="text-gray-700 mb-6 text-center text-lg">
                    You have not logged a bowel movement for **three consecutive days**.
                    It's highly recommended to consult a doctor or consider taking a mild laxative
                    if you are experiencing discomfort. Please prioritize your health!
                </p>
                <div className="flex justify-center">
                    <button
                        onClick={onClose}
                        className="px-6 py-3 bg-red-500 text-white font-bold rounded-lg shadow-lg hover:bg-red-600 transition duration-300"
                    >
                        I Understand
                    </button>
                </div>
            </div>
        </div>
    );
};


// --- MAIN APP COMPONENT ---

export default function App() {
    const [userId, setUserId] = useState(null);
    const [isAuthReady, setIsAuthReady] = useState(false);
    const [logs, setLogs] = useState({}); // Stores all log entries by date { 'YYYY-MM-DD': { status: 'Yes'/'No', timestamp: ms } }
    const [nextReminderTime, setNextReminderTime] = useState(getNextReminderTime('No', null));
    const [alertStreak, setAlertStreak] = useState(false);
    const [loading, setLoading] = useState(true);

    // 1. Authentication & Initialization
    useEffect(() => {
        // --- NEW: Request notification permission immediately when the app loads ---
        requestNotificationPermission();

        if (!auth) {
            setLoading(false);
            return;
        }

        const handleAuth = async (user) => {
            if (user) {
                setUserId(user.uid);
            } else {
                try {
                    // Sign in anonymously if no token, otherwise use the provided token
                    if (initialAuthToken) {
                        const result = await signInWithCustomToken(auth, initialAuthToken);
                        setUserId(result.user.uid);
                    } else {
                        const result = await signInAnonymously(auth);
                        setUserId(result.user.uid);
                    }
                } catch (error) {
                    console.error("Firebase Auth failed:", error);
                }
            }
            setIsAuthReady(true);
            setLoading(false);
        };

        const unsubscribe = onAuthStateChanged(auth, handleAuth);
        return () => unsubscribe();
    }, []);

    // 2. Firestore Listener
    useEffect(() => {
        if (!db || !userId || !isAuthReady) return;

        const logsRef = collection(db, BOWEL_LOG_PATH(userId));

        // Use onSnapshot to listen to real-time changes
        const unsubscribe = onSnapshot(logsRef, (snapshot) => {
            const newLogs = {};
            let currentStreak = 0;
            const todayStatus = snapshot.docs.find(doc => doc.id === TODAY_KEY)?.data().status;

            snapshot.docs.forEach(doc => {
                newLogs[doc.id] = doc.data();
            });

            setLogs(newLogs);

            // --- Streak Calculation (Checks for 3 consecutive days without 'Yes') ---
            let d = new Date();
            d.setHours(0, 0, 0, 0); // Start check from start of today
            
            for (let i = 0; i < 7; i++) { // Check last 7 days for safety
                const dateKey = d.toISOString().slice(0, 10);
                const log = newLogs[dateKey];

                // If today is 'Yes', the streak is broken regardless of past days
                if (dateKey === TODAY_KEY && todayStatus === 'Yes') {
                    currentStreak = 0;
                    break;
                }
                
                // If a past day has 'Yes', the streak is broken
                if (log?.status === 'Yes') {
                    currentStreak = 0;
                } else {
                    // Only increment if the day is today or has passed (not a future date)
                    if (d.getTime() <= Date.now() + (24 * 60 * 60 * 1000)) { 
                        currentStreak++;
                    }
                }

                if (currentStreak >= 3) {
                    setAlertStreak(true);
                    break;
                }
                d.setDate(d.getDate() - 1); // Move back one day
            }

            // --- Calculate Next Reminder Time based on logs ---
            const todayLog = newLogs[TODAY_KEY];
            let newNextReminderTime;

            if (todayLog && todayLog.status === 'Yes') {
                // Done for the day
                newNextReminderTime = getNextReminderTime('Yes', todayLog.timestamp);
            } else if (todayLog && todayLog.nextReminderTime) {
                // Use custom 8hr delay time from Firestore
                newNextReminderTime = todayLog.nextReminderTime;
            } else {
                // Use fixed schedule
                newNextReminderTime = getNextReminderTime('No', todayLog ? todayLog.timestamp : null);
            }

            setNextReminderTime(newNextReminderTime);
            setLoading(false); // Done loading initial data
        }, (error) => {
            console.error("Error fetching logs:", error);
            setLoading(false);
        });

        return () => unsubscribe();
    }, [db, userId, isAuthReady]);

    // 3. Prompt Visibility Timer & Notification Trigger (Modified)
    useEffect(() => {
        const checkPromptAndNotify = () => {
            if (Date.now() >= nextReminderTime) {
                // 1. Trigger Web Notification
                sendNotification();

                // 2. Force a state update to trigger the in-app prompt
                setNextReminderTime(t => t);
            }
        };

        const timer = setInterval(checkPromptAndNotify, 30000); // Check every 30 seconds for snappier notifications
        return () => clearInterval(timer);
    }, [nextReminderTime]);


    // 4. Action Handlers (YES/NO)
    const updateLog = useCallback(async (status, customNextReminder = null) => {
        if (!db || !userId) return;

        const now = Date.now();
        const logRef = doc(db, BOWEL_LOG_PATH(userId), TODAY_KEY);

        // Get the next reminder time based on the status
        const nextTime = customNextReminder || getNextReminderTime(status === 'Yes' ? TODAY_KEY : null, now);

        const data = {
            status: status,
            timestamp: now, // Last interaction time
            nextReminderTime: nextTime,
        };

        try {
            await setDoc(logRef, data, { merge: true });
        } catch (error) {
            console.error("Error logging bowel movement:", error);
        }
    }, [db, userId]);

    const handleYes = () => {
        updateLog('Yes');
        // Close alert streak if applicable
        if (alertStreak) setAlertStreak(false);
    };

    const handleNo = () => {
        // Set an 8-hour reminder from now
        const customNextReminder = Date.now() + EIGHT_HOURS_MS;
        updateLog('No', customNextReminder);
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center min-h-screen bg-gray-50">
                <Loader className="w-8 h-8 animate-spin text-indigo-600" />
                <p className="ml-3 text-gray-700">Loading your profile...</p>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-gray-50 p-4 sm:p-8 font-['Inter']">
            <header className="text-center py-6 mb-8 bg-white shadow-md rounded-xl">
                <h1 className="text-4xl font-extrabold text-indigo-600 tracking-tight">
                    <span role="img" aria-label="Poop Emoji" className="text-3xl mr-2">💩</span>
                    Bowel Health Tracker
                </h1>
                <p className="text-gray-500 mt-1">Consistency is key to health.</p>
            </header>

            <main className="space-y-8 max-w-4xl mx-auto">
                {/* Daily Prompt / Schedule Card */}
                <PromptCard
                    status={logs[TODAY_KEY]?.status || 'Pending'}
                    nextReminderTime={nextReminderTime}
                    onYes={handleYes}
                    onNo={handleNo}
                />

                {/* 3-Day Alert Modal */}
                <AlertModal
                    isVisible={alertStreak}
                    onClose={() => setAlertStreak(false)}
                />

                {/* Calendar View */}
                <LogCalendar logs={logs} userId={userId} />

                {/* Instructions and Details */}
                <div className="p-6 bg-white rounded-xl shadow-lg border border-gray-100">
                    <h3 className="text-xl font-semibold text-gray-800 mb-3 flex items-center">
                        <MessageSquare className="w-5 h-5 mr-2 text-indigo-500" /> Reminder Logic & Notifications
                    </h3>
                    <ul className="text-gray-600 space-y-2 list-disc list-inside">
                        <li>**Notification Permission:** The app now automatically asks for permission on load, which is necessary for notifications on your phone.</li>
                        <li>**Web Notifications:** When a check-in is due, a notification will appear on your screen (if the app is open or running in the background/minimized).</li>
                        <li>**Reminder Schedule:** Fixed checks are at **9:00, 17:00, and 23:00** local time.</li>
                        <li>**8-Hour Override:** Answering "No" sets the next reminder for 8 hours later. Answering "Yes" cancels all future reminders for the day.</li>
                    </ul>
                </div>

            </main>
        </div>
    );
}
