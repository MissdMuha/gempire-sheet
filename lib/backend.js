import { createClient } from './supabase.js';

const SUPABASE_URL = 'https://fzfijdsjgxoympldpwyq.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6ZmlqZHNqZ3hveW1wbGRwd3lxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNDY2NzAsImV4cCI6MjA5NDcyMjY3MH0.iAADzjFKSLEr1DHdQPq3j4Ji6tdh-NZhrTfIsvdxUgA';

export const API = { url: SUPABASE_URL, anon: SUPABASE_KEY };
export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
